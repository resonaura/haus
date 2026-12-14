/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  parseCanonical,
  type ReleaseInventory,
  type TrustDomain,
} from '../../packages/core/src/protocol/releases.ts';
import { reserveUpdateWriter } from '../../apps/hub/src/storage/updates/writer.ts';
import { verifyBundle } from '../updates/bundle.ts';
import { persist, privateDirectory, readSmall, type Enrollment } from '../updates/trust.ts';
import {
  assertContainerConfigRetained,
  DIGEST_RE,
  formatPinnedImageRef,
  normalizeOciArch,
  SAFE_REPO_RE,
  SAFE_SERVICE_RE,
  verifyOciProvenance,
  type DockerCommandPort,
  type DockerContainerInspection,
} from './oci.ts';
import {
  allowAutomaticRollback,
  assertSupportedBackend,
  type RollbackPolicy,
  type RunningHealthProbe,
} from './types.ts';

export {
  assertContainerConfigRetained,
  composeHasNoSocketProxy,
  createExecFileDockerPort,
  formatPinnedImageRef,
  normalizeOciArch,
  verifyOciProvenance,
  type DockerCommandPort,
  type DockerContainerInspection,
  type DockerImageInspection,
  type DockerMountRecord,
  type OciProvenanceDocument,
} from './oci.ts';

export interface DockerReleaseRecord {
  readonly releaseId: string;
  readonly buildId: string;
  readonly version: string;
  readonly sequence: number;
  readonly imageRef: string;
  readonly imageDigest: string;
}

export interface DockerSupervisorState {
  readonly domain: TrustDomain;
  readonly serviceName: string;
  readonly pinnedRepository: string;
  readonly inventory: ReleaseInventory;
  readonly floor: number;
  readonly lastTime: number;
  readonly active?: DockerReleaseRecord;
  readonly previous?: DockerReleaseRecord;
  readonly status: 'idle' | 'committed' | 'rolled_back' | 'recovery_required';
  readonly lastOperationId?: string;
  readonly lastError?: string;
}

export interface DockerSupervisorOptions {
  readonly stateDir: string;
  readonly projectDir: string;
  readonly composeFile: string;
  readonly serviceName: string;
  readonly pinnedRepository: string;
  readonly expectedArch: string;
  readonly currentInventory: ReleaseInventory;
  readonly trust: () => Enrollment;
  readonly docker: DockerCommandPort;
  readonly probeHealth: (expected: DockerReleaseRecord) => Promise<RunningHealthProbe>;
  readonly rollbackPolicy?: RollbackPolicy;
  readonly platform?: NodeJS.Platform;
  readonly clock?: () => number;
}

export class DockerComposeSupervisor {
  private readonly stateDir: string;
  private readonly projectDir: string;
  private readonly composeFile: string;
  private readonly serviceName: string;
  private readonly pinnedRepository: string;
  private readonly expectedArch: string;
  private readonly trust: () => Enrollment;
  private readonly docker: DockerCommandPort;
  private readonly probeHealth: (expected: DockerReleaseRecord) => Promise<RunningHealthProbe>;
  private readonly rollbackPolicy: RollbackPolicy;
  private readonly clock: () => number;
  private state: DockerSupervisorState;

  constructor(options: DockerSupervisorOptions) {
    const domain = options.currentInventory.domain;
    assertSupportedBackend('docker-compose', options.platform ?? process.platform, domain);
    if (!SAFE_SERVICE_RE.test(options.serviceName)) throw new Error('invalid-service-name');
    if (!SAFE_REPO_RE.test(options.pinnedRepository) || options.pinnedRepository.includes(':'))
      throw new Error('invalid-oci-repository');
    const rollbackPolicy =
      options.rollbackPolicy ?? (domain === 'production' ? 'manual' : 'auto-dev');
    if (domain === 'production' && rollbackPolicy === 'auto')
      throw new Error('production-auto-rollback-forbidden');

    this.stateDir = options.stateDir;
    privateDirectory(this.stateDir);
    this.projectDir = options.projectDir;
    this.composeFile = options.composeFile;
    this.serviceName = options.serviceName;
    this.pinnedRepository = options.pinnedRepository;
    this.expectedArch = options.expectedArch;
    this.trust = options.trust;
    this.docker = options.docker;
    this.probeHealth = options.probeHealth;
    this.rollbackPolicy = rollbackPolicy;
    this.clock = options.clock ?? Date.now;

    const file = join(this.stateDir, 'docker-supervisor.json');
    if (existsSync(file)) {
      const saved = parseCanonical(readSmall(file, true));
      if (!saved || typeof saved !== 'object' || !('inventory' in saved))
        throw new Error('corrupt-docker-supervisor-state');
      this.state = saved as DockerSupervisorState;
    } else {
      this.state = {
        domain,
        serviceName: options.serviceName,
        pinnedRepository: options.pinnedRepository,
        inventory: options.currentInventory,
        floor: options.currentInventory.sequence,
        lastTime: 0,
        status: 'idle',
      };
    }
  }

  snapshot(): DockerSupervisorState {
    return structuredClone(this.state);
  }

  private save(next: DockerSupervisorState): void {
    const now = this.clock();
    if (!Number.isSafeInteger(now) || now <= 0 || now < this.state.lastTime)
      throw new Error('untrusted-time');
    const clean = JSON.parse(JSON.stringify({ ...next, lastTime: now })) as DockerSupervisorState;
    persist(join(this.stateDir, 'docker-supervisor.json'), clean);
    this.state = clean;
  }

  private async writePinnedOverride(record: DockerReleaseRecord): Promise<string> {
    const fileName = 'compose.pinned.yaml';
    const fullPath = join(this.projectDir, fileName);
    const tempPath = join(this.projectDir, '.' + fileName + '.' + randomUUID());
    const yaml = [
      '# Managed by Haus external supervisor — image digest override only.',
      'services:',
      `  ${this.serviceName}:`,
      `    image: "${record.imageRef}"`,
      '    environment:',
      `      HAUS_VERSION: "${record.version}"`,
      `      HAUS_BUILD_ID: "${record.buildId}"`,
      `      HAUS_RELEASE_ID: "${record.releaseId}"`,
      '',
    ].join('\n');
    await writeFile(tempPath, yaml, { mode: 0o600, flag: 'wx', flush: true });
    await rename(tempPath, fullPath);
    return fileName;
  }

  private async restorePrevious(
    previous: DockerReleaseRecord,
    baseline: DockerContainerInspection,
    reason: string,
    opId: string,
  ): Promise<DockerSupervisorState> {
    try {
      const override = await this.writePinnedOverride(previous);
      await this.docker.applyComposeOverride(
        this.projectDir,
        this.composeFile,
        override,
        this.serviceName,
      );
      const restored = await this.docker.inspectService(
        this.projectDir,
        this.composeFile,
        this.serviceName,
      );
      if (!restored.running || restored.imageDigest !== previous.imageDigest)
        throw new Error('rollback-digest-mismatch');
      assertContainerConfigRetained(baseline, restored);
      const probe = await this.probeHealth(previous);
      if (!probe.ok || probe.buildId !== previous.buildId || probe.releaseId !== previous.releaseId)
        throw new Error(probe.error ?? 'rollback-health-failed');
      this.save({
        ...this.state,
        active: previous,
        status: 'rolled_back',
        lastOperationId: opId,
        lastError: reason,
      });
      return this.snapshot();
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'rollback-failed';
      await this.docker
        .stopService(this.projectDir, this.composeFile, this.serviceName)
        .catch(() => undefined);
      this.save({
        ...this.state,
        status: 'recovery_required',
        lastOperationId: opId,
        lastError: reason + ':rollback:' + msg,
      });
      return this.snapshot();
    }
  }

  async apply(bundleDir: string): Promise<DockerSupervisorState> {
    const release = await reserveUpdateWriter(join(this.stateDir, 'docker-supervisor.sqlite'));
    try {
      if (this.state.status === 'recovery_required')
        throw new Error('supervisor-recovery-required');
      const now = this.clock();
      if (now < this.state.lastTime) throw new Error('untrusted-time');

      const { manifest } = await verifyBundle(bundleDir, this.trust(), this.state.inventory, now);
      if (manifest.sequence <= this.state.floor) throw new Error('replay');
      const provenance = await verifyOciProvenance(
        bundleDir,
        manifest,
        this.pinnedRepository,
        this.expectedArch,
      );
      const imageRef = formatPinnedImageRef(provenance.repository, provenance.digest);

      await this.docker.pullByDigest(imageRef);
      const pulled = await this.docker.inspectImage(imageRef);
      if (!pulled.repoDigests.includes(imageRef)) throw new Error('pulled-digest-mismatch');
      if (pulled.os !== manifest.target.os) throw new Error('pulled-os-mismatch');
      if (normalizeOciArch(pulled.architecture) !== normalizeOciArch(this.expectedArch))
        throw new Error('pulled-arch-mismatch');

      const baseline = await this.docker.inspectService(
        this.projectDir,
        this.composeFile,
        this.serviceName,
      );
      if (!DIGEST_RE.test(baseline.imageDigest)) throw new Error('unpinned-running-container');

      const previousRecord: DockerReleaseRecord = this.state.active ?? {
        releaseId: 'pre-existing',
        buildId: 'pre-existing',
        version: this.state.inventory.version,
        sequence: this.state.inventory.sequence,
        imageRef: formatPinnedImageRef(this.pinnedRepository, baseline.imageDigest),
        imageDigest: baseline.imageDigest,
      };
      const candidate: DockerReleaseRecord = {
        releaseId: manifest.releaseId,
        buildId: manifest.buildId,
        version: manifest.version,
        sequence: manifest.sequence,
        imageRef,
        imageDigest: provenance.digest,
      };
      const opId = randomUUID();

      try {
        const override = await this.writePinnedOverride(candidate);
        await this.docker.applyComposeOverride(
          this.projectDir,
          this.composeFile,
          override,
          this.serviceName,
        );
        const inspected = await this.docker.inspectService(
          this.projectDir,
          this.composeFile,
          this.serviceName,
        );
        if (!inspected.running || inspected.imageDigest !== candidate.imageDigest)
          throw new Error('running-digest-mismatch');
        assertContainerConfigRetained(baseline, inspected);
        const probe = await this.probeHealth(candidate);
        if (
          !probe.ok ||
          probe.buildId !== candidate.buildId ||
          probe.releaseId !== candidate.releaseId ||
          probe.version !== candidate.version
        ) {
          throw new Error(probe.error ?? 'container-health-failed');
        }
        this.save({
          ...this.state,
          active: candidate,
          previous: previousRecord,
          floor: Math.max(this.state.floor, manifest.sequence),
          inventory: {
            ...this.state.inventory,
            version: manifest.version,
            sequence: manifest.sequence,
            schema: manifest.data.next,
            parts: manifest.artifacts.map(({ signature: _s, ...p }) => p),
          },
          status: 'committed',
          lastOperationId: opId,
          lastError: undefined,
        });
        return this.snapshot();
      } catch (error) {
        const reason = error instanceof Error ? error.message : 'docker-apply-failed';
        if (
          allowAutomaticRollback(manifest.domain, this.rollbackPolicy, manifest.data.reversible)
        ) {
          return this.restorePrevious(previousRecord, baseline, reason, opId);
        }
        await this.docker
          .stopService(this.projectDir, this.composeFile, this.serviceName)
          .catch(() => undefined);
        this.save({
          ...this.state,
          previous: previousRecord,
          status: 'recovery_required',
          lastOperationId: opId,
          lastError: reason,
        });
        return this.snapshot();
      }
    } finally {
      await release();
    }
  }

  async rollback(baseline: DockerContainerInspection): Promise<DockerSupervisorState> {
    const release = await reserveUpdateWriter(join(this.stateDir, 'docker-supervisor.sqlite'));
    try {
      if (!this.state.previous) throw new Error('no-previous-digest');
      return await this.restorePrevious(
        this.state.previous,
        baseline,
        'manual-rollback',
        randomUUID(),
      );
    } finally {
      await release();
    }
  }
}
