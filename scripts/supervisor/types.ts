/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { ReleaseInventory, TrustDomain } from '../../packages/core/src/protocol/releases.ts';
import type { UpdateCheckpoint } from '../../apps/hub/src/storage/updates/checkpoint.ts';

export type OsBackend = 'systemd' | 'launchd' | 'docker-compose' | 'process';

export type RollbackPolicy = 'auto-dev' | 'manual' | 'auto';

export type SupervisorPhase =
  | 'idle'
  | 'staging'
  | 'fencing'
  | 'checkpointing'
  | 'switching'
  | 'starting'
  | 'verifying'
  | 'committed'
  | 'fencing_candidate'
  | 'restoring_checkpoint'
  | 'rolling_back'
  | 'verifying_rollback'
  | 'rolled_back'
  | 'recovery_required';

export const TERMINAL_SUPERVISOR_PHASES: ReadonlySet<SupervisorPhase> = new Set([
  'idle',
  'committed',
  'rolled_back',
  'recovery_required',
]);

export function assertSupportedBackend(
  backend: string,
  platform: NodeJS.Platform = process.platform,
  domain: TrustDomain = 'dev',
): asserts backend is OsBackend {
  switch (backend) {
    case 'systemd':
      if (platform !== 'linux') throw new Error('unsupported-os-backend:systemd-requires-linux');
      return;
    case 'launchd':
      if (platform !== 'darwin') throw new Error('unsupported-os-backend:launchd-requires-darwin');
      return;
    case 'docker-compose':
      if (platform !== 'linux' && platform !== 'darwin')
        throw new Error('unsupported-os-backend:docker-compose-unsupported-platform');
      return;
    case 'process':
      if (platform !== 'linux' && platform !== 'darwin')
        throw new Error('unsupported-os-backend:process-unsupported-platform');
      if (domain !== 'dev') throw new Error('unsupported-os-backend:process-dev-only');
      return;
    default:
      throw new Error('unsupported-os-backend:unknown');
  }
}

export function allowAutomaticRollback(
  domain: TrustDomain,
  policy: RollbackPolicy,
  reversible: boolean,
): boolean {
  if (domain === 'production' && policy === 'auto')
    throw new Error('production-auto-rollback-forbidden');
  if (!reversible) return false;
  if (domain === 'production') return false;
  return policy === 'auto-dev' || policy === 'auto';
}

export interface StagedRelease {
  readonly releaseId: string;
  readonly buildId: string;
  readonly version: string;
  readonly sequence: number;
  readonly domain: TrustDomain;
  readonly dir: string;
  readonly entrypoint: string;
  readonly entrypointSha256: string;
  readonly partSha256: string;
  readonly schema: number;
  readonly reversible: boolean;
}

export interface RunningHealthProbe {
  readonly ok: boolean;
  readonly status?: string;
  readonly version?: string;
  readonly buildId?: string;
  readonly releaseId?: string;
  readonly entrypointSha256?: string;
  readonly pid?: number;
  readonly error?: string;
}

export interface ServiceControllerPort {
  readonly backend: OsBackend;
  stopAndFence(
    timeoutMs: number,
  ): Promise<{ readonly fenced: boolean; readonly previousPid?: number }>;
  isRunning(): Promise<boolean>;
  start(release: StagedRelease): Promise<{ readonly pid?: number }>;
  probeHealth(release: StagedRelease, timeoutMs: number): Promise<RunningHealthProbe>;
}

export interface CheckpointPort {
  checkpointAndSwitch(
    select: (checkpoint: UpdateCheckpoint) => Promise<void>,
  ): Promise<UpdateCheckpoint>;
  restoreCheckpoint(checkpoint: UpdateCheckpoint): Promise<UpdateCheckpoint>;
  verifyRestoredData?(restoredPath: string): Promise<boolean>;
}

export class SupervisorInterruptError extends Error {
  readonly interruptedPhase: SupervisorPhase;
  constructor(phase: SupervisorPhase) {
    super('supervisor-interrupted:' + phase);
    this.name = 'SupervisorInterruptError';
    this.interruptedPhase = phase;
  }
}

export interface SupervisorOperation {
  readonly operationId: string;
  readonly releaseId: string;
  readonly buildId: string;
  readonly version: string;
  readonly revision: number;
  readonly phase: SupervisorPhase;
  readonly candidateDir?: string;
  readonly candidateEntrypoint?: string;
  readonly candidateEntrypointSha256?: string;
  readonly candidatePartSha256?: string;
  readonly candidatePartSize?: number;
  readonly candidateSequence?: number;
  readonly candidateSchema?: number;
  readonly candidateReversible?: boolean;
  readonly fencedPreviousPid?: number;
  readonly checkpoint?: UpdateCheckpoint;
  readonly error?: string;
}

export interface SupervisorState {
  readonly backend: OsBackend;
  readonly domain: TrustDomain;
  readonly inventory: ReleaseInventory;
  readonly floor: number;
  readonly lastTime: number;
  readonly active?: StagedRelease;
  readonly previous?: StagedRelease;
  readonly operation?: SupervisorOperation;
  readonly history: readonly SupervisorOperation[];
}
