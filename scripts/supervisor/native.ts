/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  canonical,
  parseCanonical,
  type ReleaseInventory,
  type ReleaseManifest,
} from '../../packages/core/src/protocol/releases.ts';
import type { UpdateCheckpoint } from '../../apps/hub/src/storage/updates/checkpoint.ts';
import { reserveUpdateWriter } from '../../apps/hub/src/storage/updates/writer.ts';
import { verifyBundle } from '../updates/bundle.ts';
import { persist, privateDirectory, readSmall, type Enrollment } from '../updates/trust.ts';
import {
  allowAutomaticRollback,
  assertSupportedBackend,
  SupervisorInterruptError,
  TERMINAL_SUPERVISOR_PHASES,
  type CheckpointPort,
  type OsBackend,
  type RollbackPolicy,
  type ServiceControllerPort,
  type StagedRelease,
  type SupervisorOperation,
  type SupervisorPhase,
  type SupervisorState,
} from './types.ts';
import {
  atomicSwitchCurrent,
  readActivePointer,
  stageWorkspaceRelease,
  verifyVersionDirectory,
} from './workspace.ts';

export interface NativeSupervisorOptions {
  readonly rootDir: string;
  readonly backend: OsBackend;
  readonly platform?: NodeJS.Platform;
  readonly rollbackPolicy?: RollbackPolicy;
  readonly entrypoint?: string;
  readonly currentInventory: ReleaseInventory;
  readonly trust: () => Enrollment;
  readonly controller: ServiceControllerPort;
  readonly checkpoint?: CheckpointPort;
  readonly clock?: () => number;
  readonly stopTimeoutMs?: number;
  readonly healthTimeoutMs?: number;
  readonly hostRuntime?: string;
  readonly hostDependencies?: Readonly<Record<string, string>>;
  readonly faultHook?: (phase: SupervisorPhase) => Promise<void> | void;
}

export class NativeHubSupervisor {
  private readonly rootDir: string;
  private readonly rollbackPolicy: RollbackPolicy;
  private readonly entrypoint: string;
  private readonly trust: () => Enrollment;
  private readonly controller: ServiceControllerPort;
  private readonly checkpoint?: CheckpointPort;
  private readonly clock: () => number;
  private readonly stopTimeoutMs: number;
  private readonly healthTimeoutMs: number;
  private readonly hostRuntime?: string;
  private readonly hostDependencies?: Readonly<Record<string, string>>;
  private readonly faultHook?: (phase: SupervisorPhase) => Promise<void> | void;
  private state: SupervisorState;

  constructor(options: NativeSupervisorOptions) {
    const domain = options.currentInventory.domain;
    assertSupportedBackend(options.backend, options.platform ?? process.platform, domain);
    if (options.controller.backend !== options.backend)
      throw new Error('controller-backend-mismatch');
    if (domain === 'production' && options.faultHook)
      throw new Error('production-fault-hook-forbidden');
    const rollbackPolicy =
      options.rollbackPolicy ?? (domain === 'production' ? 'manual' : 'auto-dev');
    if (domain === 'production' && rollbackPolicy === 'auto')
      throw new Error('production-auto-rollback-forbidden');

    this.rootDir = options.rootDir;
    privateDirectory(this.rootDir);
    this.rollbackPolicy = rollbackPolicy;
    this.entrypoint = options.entrypoint ?? 'apps/hub/dist/main.js';
    this.trust = options.trust;
    this.controller = options.controller;
    this.checkpoint = options.checkpoint;
    this.clock = options.clock ?? Date.now;
    this.stopTimeoutMs = options.stopTimeoutMs ?? 5000;
    this.healthTimeoutMs = options.healthTimeoutMs ?? 5000;
    this.hostRuntime = options.hostRuntime;
    this.hostDependencies = options.hostDependencies;
    this.faultHook = options.faultHook;

    const stateFile = join(this.rootDir, 'supervisor.json');
    if (existsSync(stateFile)) {
      const saved = parseCanonical(readSmall(stateFile, true));
      if (!saved || typeof saved !== 'object' || !('inventory' in saved))
        throw new Error('corrupt-supervisor-state');
      const state = saved as SupervisorState;
      if (
        state.domain !== domain ||
        state.backend !== options.backend ||
        canonical(state.inventory.target) !== canonical(options.currentInventory.target)
      ) {
        throw new Error('supervisor-target-changed');
      }
      this.state = state;
    } else {
      this.state = {
        backend: options.backend,
        domain,
        inventory: options.currentInventory,
        floor: options.currentInventory.sequence,
        lastTime: 0,
        history: [],
      };
    }
  }

  snapshot(): SupervisorState {
    return structuredClone(this.state);
  }

  private save(next: SupervisorState): void {
    const now = this.clock();
    if (!Number.isSafeInteger(now) || now <= 0 || now < this.state.lastTime)
      throw new Error('untrusted-time');
    const clean = JSON.parse(JSON.stringify({ ...next, lastTime: now })) as SupervisorState;
    persist(join(this.rootDir, 'supervisor.json'), clean);
    this.state = clean;
  }

  private async withWriter<T>(action: () => Promise<T>): Promise<T> {
    const release = await reserveUpdateWriter(join(this.rootDir, 'supervisor.sqlite'));
    try {
      return await action();
    } finally {
      await release();
    }
  }

  private async transition(
    phase: SupervisorPhase,
    patch: Partial<SupervisorOperation> = {},
    statePatch: Partial<SupervisorState> = {},
  ): Promise<SupervisorOperation> {
    const current = this.state.operation;
    if (!current) throw new Error('no-active-operation');
    const nextOp: SupervisorOperation = {
      ...current,
      ...patch,
      phase,
      revision: current.revision + 1,
    };
    const history =
      TERMINAL_SUPERVISOR_PHASES.has(phase) && phase !== 'idle'
        ? [...this.state.history.slice(-15), nextOp]
        : this.state.history;
    this.save({ ...this.state, ...statePatch, operation: nextOp, history });
    if (this.faultHook) await this.faultHook(phase);
    return nextOp;
  }

  private async verifyCandidateHealth(staged: StagedRelease): Promise<void> {
    const pointer = await readActivePointer(this.rootDir);
    if (
      !pointer ||
      pointer.releaseId !== staged.releaseId ||
      pointer.buildId !== staged.buildId ||
      pointer.entrypointSha256 !== staged.entrypointSha256
    ) {
      throw new Error('active-executable-mismatch');
    }
    const probe = await this.controller.probeHealth(staged, this.healthTimeoutMs);
    if (!probe.ok) throw new Error(probe.error ?? 'health-check-failed');
    if (
      probe.buildId !== staged.buildId ||
      probe.releaseId !== staged.releaseId ||
      probe.version !== staged.version
    ) {
      throw new Error('running-build-mismatch');
    }
  }

  private async executeRollback(reason: string): Promise<SupervisorOperation> {
    const previous = this.state.previous ?? this.state.active;
    if (!previous) {
      await this.controller.stopAndFence(this.stopTimeoutMs).catch(() => undefined);
      return this.transition('recovery_required', { error: reason + ':no-previous-release' });
    }
    try {
      await this.transition('fencing_candidate', { error: reason });
      const fenced = await this.controller.stopAndFence(this.stopTimeoutMs);
      if (!fenced.fenced || (await this.controller.isRunning()))
        throw new Error('candidate-fence-failed');

      const cp = this.state.operation?.checkpoint;
      if (cp && this.checkpoint) {
        await this.transition('restoring_checkpoint');
        const restored = await this.checkpoint.restoreCheckpoint(cp);
        if (this.checkpoint.verifyRestoredData) {
          const readable = await this.checkpoint.verifyRestoredData(restored.path);
          if (!readable) throw new Error('restored-data-unreadable');
        }
      }

      await this.transition('rolling_back');
      const verifiedPrev = await verifyVersionDirectory(previous.dir, previous.releaseId);
      if (
        verifiedPrev.buildId !== previous.buildId ||
        verifiedPrev.entrypointSha256 !== previous.entrypointSha256
      ) {
        throw new Error('previous-release-tampered');
      }
      await atomicSwitchCurrent(this.rootDir, verifiedPrev.dir);
      await this.controller.start(verifiedPrev);

      await this.transition('verifying_rollback');
      await this.verifyCandidateHealth(verifiedPrev);
      return this.transition('rolled_back', {}, { active: verifiedPrev });
    } catch (error) {
      if (error instanceof SupervisorInterruptError) throw error;
      const msg = error instanceof Error ? error.message : 'rollback-failed';
      await this.controller.stopAndFence(this.stopTimeoutMs).catch(() => undefined);
      return this.transition('recovery_required', { error: reason + ':rollback:' + msg });
    }
  }

  private commitInventory(manifest: ReleaseManifest): ReleaseInventory {
    return {
      ...this.state.inventory,
      version: manifest.version,
      sequence: manifest.sequence,
      schema: manifest.data.next,
      parts: manifest.artifacts.map(({ signature: _signature, ...part }) => part),
    };
  }

  async apply(bundleDir: string): Promise<SupervisorOperation> {
    return this.withWriter(async () => {
      const existingOp = this.state.operation;
      if (
        existingOp &&
        (!TERMINAL_SUPERVISOR_PHASES.has(existingOp.phase) ||
          existingOp.phase === 'recovery_required')
      ) {
        throw new Error('supervisor-busy-or-recovery-required');
      }

      const now = this.clock();
      if (now < this.state.lastTime) throw new Error('untrusted-time');
      const { manifest } = await verifyBundle(bundleDir, this.trust(), this.state.inventory, now);
      if (manifest.product !== 'hub') throw new Error('unexpected-release-product');
      if (manifest.sequence <= this.state.floor) throw new Error('replay');

      const priorActive = this.state.active;
      const op: SupervisorOperation = {
        operationId: randomUUID(),
        releaseId: manifest.releaseId,
        buildId: manifest.buildId,
        version: manifest.version,
        revision: (existingOp?.revision ?? 0) + 1,
        phase: 'staging',
        candidateSequence: manifest.sequence,
        candidateSchema: manifest.data.next,
        candidateReversible: manifest.data.reversible,
      };
      this.save({ ...this.state, previous: priorActive, operation: op });
      if (this.faultHook) await this.faultHook('staging');

      let staged: StagedRelease;
      try {
        staged = await stageWorkspaceRelease({
          rootDir: this.rootDir,
          bundleDir,
          manifest,
          entrypoint: this.entrypoint,
          hostRuntime: this.hostRuntime,
          hostDependencies: this.hostDependencies,
        });
      } catch (error) {
        const msg = error instanceof Error ? error.message : 'staging-failed';
        return this.transition('rolled_back', { error: 'staging:' + msg });
      }

      await this.transition('fencing', {
        candidateDir: staged.dir,
        candidateEntrypoint: staged.entrypoint,
        candidateEntrypointSha256: staged.entrypointSha256,
        candidatePartSha256: staged.partSha256,
        candidatePartSize: manifest.artifacts.find((a) => a.role === 'workspace')?.size,
      });

      const fenced = await this.controller.stopAndFence(this.stopTimeoutMs);
      if (!fenced.fenced || (await this.controller.isRunning())) {
        return this.transition('recovery_required', { error: 'old-owner-fence-failed' });
      }

      let switched = false;
      try {
        await this.transition('checkpointing', { fencedPreviousPid: fenced.previousPid });
        const performSwitch = async (checkpoint?: UpdateCheckpoint) => {
          await atomicSwitchCurrent(this.rootDir, staged.dir);
          switched = true;
          await this.transition('switching', checkpoint ? { checkpoint } : {}, {
            floor: Math.max(this.state.floor, manifest.sequence),
          });
        };
        if (this.checkpoint) {
          await this.checkpoint.checkpointAndSwitch(async (cp) => performSwitch(cp));
        } else {
          await performSwitch();
        }

        await this.transition('starting');
        await this.controller.start(staged);

        await this.transition('verifying');
        await this.verifyCandidateHealth(staged);

        return this.transition(
          'committed',
          {},
          {
            active: staged,
            previous: priorActive,
            floor: Math.max(this.state.floor, manifest.sequence),
            inventory: this.commitInventory(manifest),
          },
        );
      } catch (error) {
        if (error instanceof SupervisorInterruptError) throw error;
        const msg = error instanceof Error ? error.message : 'activation-failed';
        if (!switched) {
          if (priorActive) return this.executeRollback('pre-switch:' + msg);
          return this.transition('recovery_required', { error: 'pre-switch:' + msg });
        }
        const canAutoRollback = allowAutomaticRollback(
          manifest.domain,
          this.rollbackPolicy,
          manifest.data.reversible,
        );
        if (canAutoRollback && priorActive) return this.executeRollback(msg);
        await this.controller.stopAndFence(this.stopTimeoutMs).catch(() => undefined);
        return this.transition('recovery_required', { error: msg });
      }
    });
  }

  async rollback(): Promise<SupervisorOperation> {
    return this.withWriter(async () => {
      if (!this.state.operation) throw new Error('no-operation-to-rollback');
      return this.executeRollback('manual-rollback');
    });
  }

  async recover(): Promise<SupervisorOperation | undefined> {
    return this.withWriter(async () => {
      const op = this.state.operation;
      if (!op || TERMINAL_SUPERVISOR_PHASES.has(op.phase)) return op;

      if (
        op.phase === 'fencing_candidate' ||
        op.phase === 'restoring_checkpoint' ||
        op.phase === 'rolling_back' ||
        op.phase === 'verifying_rollback'
      ) {
        return this.executeRollback(op.error ?? 'interrupted-rollback');
      }

      const pointer = await readActivePointer(this.rootDir).catch(() => undefined);
      const pointedToCandidate = pointer !== undefined && pointer.releaseId === op.releaseId;

      if (!pointedToCandidate) {
        // Interrupted before the atomic switch happened; ensure previous stays healthy.
        const prev = this.state.previous ?? this.state.active;
        if (!prev) return this.transition('rolled_back', { error: 'interrupted-before-switch' });
        if (!(await this.controller.isRunning())) {
          await atomicSwitchCurrent(this.rootDir, prev.dir);
          await this.controller.start(prev);
        }
        try {
          await this.verifyCandidateHealth(prev);
          return this.transition(
            'rolled_back',
            { error: 'interrupted-before-switch' },
            { active: prev },
          );
        } catch {
          return this.transition('recovery_required', {
            error: 'previous-unhealthy-after-interrupt',
          });
        }
      }

      // Atomic switch already pointed `current` to candidate.
      const candidate = pointer;
      try {
        if (!(await this.controller.isRunning())) {
          await this.transition('starting');
          await this.controller.start(candidate);
        }
        await this.transition('verifying');
        await this.verifyCandidateHealth(candidate);
        const nextInventory: ReleaseInventory = {
          ...this.state.inventory,
          version: candidate.version,
          sequence: candidate.sequence,
          schema: candidate.schema,
          parts: this.state.inventory.parts.map((p) =>
            p.role === 'workspace'
              ? { ...p, sha256: candidate.partSha256, size: op.candidatePartSize ?? p.size }
              : p,
          ),
        };
        return this.transition(
          'committed',
          {},
          {
            active: candidate,
            floor: Math.max(this.state.floor, candidate.sequence),
            inventory: nextInventory,
          },
        );
      } catch (error) {
        if (error instanceof SupervisorInterruptError) throw error;
        const msg = error instanceof Error ? error.message : 'recovery-verify-failed';
        const reversible = op.candidateReversible ?? candidate.reversible;
        if (
          allowAutomaticRollback(this.state.domain, this.rollbackPolicy, reversible) &&
          this.state.previous
        ) {
          return this.executeRollback('interrupted:' + msg);
        }
        await this.controller.stopAndFence(this.stopTimeoutMs).catch(() => undefined);
        return this.transition('recovery_required', { error: 'interrupted:' + msg });
      }
    });
  }
}
