/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { promisify } from 'node:util';
import {
  exact,
  parseCanonical,
  type ReleaseManifest,
} from '../../packages/core/src/protocol/releases.ts';
import { digest } from '../updates/trust.ts';

const execFileAsync = promisify(execFile);

export const SAFE_REPO_RE = /^[a-z0-9][a-z0-9._/-]{0,127}$/;
export const SAFE_SERVICE_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
export const DIGEST_RE = /^sha256:[a-f0-9]{64}$/;

export function normalizeOciArch(arch: string): string {
  if (arch === 'x64' || arch === 'amd64' || arch === 'x86_64') return 'amd64';
  if (arch === 'arm64' || arch === 'aarch64') return 'arm64';
  return arch;
}

export function formatPinnedImageRef(repository: string, imageDigest: string): string {
  if (!SAFE_REPO_RE.test(repository) || repository.includes('..') || repository.includes(':'))
    throw new Error('invalid-oci-repository');
  if (!DIGEST_RE.test(imageDigest)) throw new Error('invalid-oci-digest');
  return repository + '@' + imageDigest;
}

export interface DockerMountRecord {
  readonly source: string;
  readonly destination: string;
  readonly readOnly: boolean;
}

export interface DockerContainerInspection {
  readonly running: boolean;
  readonly imageDigest: string;
  readonly mounts: readonly DockerMountRecord[];
  readonly ports: readonly string[];
  readonly envKeys: readonly string[];
  readonly secrets: readonly string[];
  readonly restartPolicy: string;
}

export interface DockerImageInspection {
  readonly repoDigests: readonly string[];
  readonly architecture: string;
  readonly os: string;
}

// Narrow typed port — never a generic Docker socket proxy or arbitrary CLI passthrough.
export interface DockerCommandPort {
  pullByDigest(imageRef: string): Promise<void>;
  inspectImage(imageRef: string): Promise<DockerImageInspection>;
  inspectService(
    projectDir: string,
    composeFile: string,
    serviceName: string,
  ): Promise<DockerContainerInspection>;
  applyComposeOverride(
    projectDir: string,
    composeFile: string,
    overrideFile: string,
    serviceName: string,
  ): Promise<void>;
  stopService(projectDir: string, composeFile: string, serviceName: string): Promise<void>;
}

export function createExecFileDockerPort(dockerBinary = 'docker'): DockerCommandPort {
  const assertSafeFile = (file: string) => {
    if (file.includes('..') || file.includes('\0') || basename(file) !== file)
      throw new Error('unsafe-compose-filename');
  };
  return {
    async pullByDigest(imageRef) {
      const [repo, dig] = imageRef.split('@');
      if (!repo || !dig || formatPinnedImageRef(repo, dig) !== imageRef)
        throw new Error('digest-pin-required');
      await execFileAsync(dockerBinary, ['pull', imageRef], { timeout: 120_000 });
    },
    async inspectImage(imageRef) {
      const [repo, dig] = imageRef.split('@');
      if (!repo || !dig || formatPinnedImageRef(repo, dig) !== imageRef)
        throw new Error('digest-pin-required');
      const { stdout } = await execFileAsync(
        dockerBinary,
        ['image', 'inspect', '--format', '{{json .}}', imageRef],
        { timeout: 15_000 },
      );
      const parsed: unknown = JSON.parse(stdout);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
        throw new Error('invalid-image-inspect');
      const rec = parsed as Record<string, unknown>;
      return {
        repoDigests: Array.isArray(rec.RepoDigests)
          ? rec.RepoDigests.filter((v): v is string => typeof v === 'string')
          : [],
        architecture: typeof rec.Architecture === 'string' ? rec.Architecture : '',
        os: typeof rec.Os === 'string' ? rec.Os : '',
      };
    },
    async inspectService(projectDir, composeFile, serviceName) {
      assertSafeFile(composeFile);
      if (!SAFE_SERVICE_RE.test(serviceName)) throw new Error('invalid-service-name');
      const { stdout: idOut } = await execFileAsync(
        dockerBinary,
        ['compose', '-f', composeFile, 'ps', '-q', serviceName],
        { cwd: projectDir, timeout: 15_000 },
      );
      const containerId = idOut.trim().split(/\r?\n/)[0] ?? '';
      if (!/^[a-f0-9]{12,64}$/.test(containerId)) throw new Error('service-container-not-found');
      const { stdout } = await execFileAsync(
        dockerBinary,
        ['inspect', '--format', '{{json .}}', containerId],
        { timeout: 15_000 },
      );
      const parsed: unknown = JSON.parse(stdout);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
        throw new Error('invalid-container-inspect');
      const rec = parsed as Record<string, unknown>;
      const state = (rec.State ?? {}) as Record<string, unknown>;
      const config = (rec.Config ?? {}) as Record<string, unknown>;
      const hostConfig = (rec.HostConfig ?? {}) as Record<string, unknown>;
      const mountsRaw = Array.isArray(rec.Mounts) ? rec.Mounts : [];
      const mounts: DockerMountRecord[] = mountsRaw
        .filter((m): m is Record<string, unknown> => Boolean(m) && typeof m === 'object')
        .map((m) => ({
          source: String(m.Source ?? m.Name ?? ''),
          destination: String(m.Destination ?? ''),
          readOnly: m.RW === false,
        }));
      const portBindings = (hostConfig.PortBindings ?? {}) as Record<string, unknown>;
      const envList = Array.isArray(config.Env) ? config.Env : [];
      const envKeys = envList
        .filter((e): e is string => typeof e === 'string' && e.includes('='))
        .map((e) => e.slice(0, e.indexOf('=')));
      const restartObj = (hostConfig.RestartPolicy ?? {}) as Record<string, unknown>;
      const imageRef = typeof config.Image === 'string' ? config.Image : '';
      const imageDigest = imageRef.includes('@') ? imageRef.slice(imageRef.indexOf('@') + 1) : '';
      return {
        running: state.Running === true,
        imageDigest,
        mounts,
        ports: Object.keys(portBindings).sort(),
        envKeys: [...new Set(envKeys)].sort(),
        secrets: mounts
          .filter((m) => m.destination.startsWith('/run/secrets/'))
          .map((m) => m.destination)
          .sort(),
        restartPolicy: typeof restartObj.Name === 'string' ? restartObj.Name : '',
      };
    },
    async applyComposeOverride(projectDir, composeFile, overrideFile, serviceName) {
      assertSafeFile(composeFile);
      assertSafeFile(overrideFile);
      if (!SAFE_SERVICE_RE.test(serviceName)) throw new Error('invalid-service-name');
      await execFileAsync(
        dockerBinary,
        [
          'compose',
          '-f',
          composeFile,
          '-f',
          overrideFile,
          'up',
          '-d',
          '--no-build',
          '--force-recreate',
          serviceName,
        ],
        { cwd: projectDir, timeout: 120_000 },
      );
    },
    async stopService(projectDir, composeFile, serviceName) {
      assertSafeFile(composeFile);
      if (!SAFE_SERVICE_RE.test(serviceName)) throw new Error('invalid-service-name');
      await execFileAsync(dockerBinary, ['compose', '-f', composeFile, 'stop', serviceName], {
        cwd: projectDir,
        timeout: 30_000,
      });
    },
  };
}

export function assertContainerConfigRetained(
  baseline: DockerContainerInspection,
  actual: DockerContainerInspection,
): void {
  const actualMounts = new Set(
    actual.mounts.map((m) => `${m.source}|${m.destination}|${m.readOnly ? 'ro' : 'rw'}`),
  );
  for (const m of baseline.mounts) {
    const key = `${m.source}|${m.destination}|${m.readOnly ? 'ro' : 'rw'}`;
    if (!actualMounts.has(key)) throw new Error('dropped-volume-or-mount:' + m.destination);
  }
  const actualPorts = new Set(actual.ports);
  for (const port of baseline.ports) {
    if (!actualPorts.has(port)) throw new Error('dropped-port-binding:' + port);
  }
  const actualEnv = new Set(actual.envKeys);
  for (const key of baseline.envKeys) {
    if (!actualEnv.has(key)) throw new Error('dropped-env-key:' + key);
  }
  const actualSecrets = new Set(actual.secrets);
  for (const secret of baseline.secrets) {
    if (!actualSecrets.has(secret)) throw new Error('dropped-secret:' + secret);
  }
  if (baseline.restartPolicy && actual.restartPolicy !== baseline.restartPolicy) {
    throw new Error('changed-restart-policy');
  }
}

export interface OciProvenanceDocument {
  readonly schema: 'haus.oci.provenance.v1';
  readonly repository: string;
  readonly digest: string;
  readonly os: string;
  readonly architecture: string;
  readonly commit: string;
  readonly buildId: string;
}

export async function verifyOciProvenance(
  bundleDir: string,
  manifest: ReleaseManifest,
  pinnedRepository: string,
  expectedArch: string,
): Promise<OciProvenanceDocument> {
  if (manifest.product !== 'docker' || !manifest.oci) throw new Error('not-docker-release');
  const part = manifest.artifacts.find((a) => a.role === 'oci-provenance');
  if (!part || part.sha256 !== manifest.oci.provenanceSha256)
    throw new Error('missing-oci-provenance');
  const raw = await readFile(join(bundleDir, part.sha256), 'utf8');
  if (digest(raw) !== manifest.oci.provenanceSha256) throw new Error('provenance-digest-mismatch');
  const doc = parseCanonical(raw);
  exact(doc, 'schema repository digest os architecture commit buildId');
  if (
    doc.schema !== 'haus.oci.provenance.v1' ||
    typeof doc.repository !== 'string' ||
    typeof doc.digest !== 'string' ||
    typeof doc.os !== 'string' ||
    typeof doc.architecture !== 'string' ||
    typeof doc.commit !== 'string' ||
    typeof doc.buildId !== 'string'
  ) {
    throw new Error('invalid-oci-provenance');
  }
  if (doc.repository !== pinnedRepository) throw new Error('untrusted-oci-repository');
  if (doc.digest !== manifest.oci.digest || !DIGEST_RE.test(doc.digest))
    throw new Error('oci-digest-mismatch');
  if (doc.os !== manifest.target.os) throw new Error('oci-os-mismatch');
  if (
    normalizeOciArch(doc.architecture) !== normalizeOciArch(manifest.target.arch) ||
    normalizeOciArch(doc.architecture) !== normalizeOciArch(expectedArch)
  ) {
    throw new Error('oci-arch-mismatch');
  }
  if (doc.commit !== manifest.commit || doc.buildId !== manifest.buildId)
    throw new Error('oci-build-provenance-mismatch');
  return {
    schema: doc.schema,
    repository: doc.repository,
    digest: doc.digest,
    os: doc.os,
    architecture: doc.architecture,
    commit: doc.commit,
    buildId: doc.buildId,
  };
}

export function composeHasNoSocketProxy(composeYaml: string): boolean {
  return !/docker-socket-proxy|socat.*docker\.sock|2375:2375/i.test(composeYaml);
}
