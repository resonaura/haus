/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { parseCanonical } from '../../packages/core/src/protocol/releases.ts';
import { reserveUpdateWriter } from '../../apps/hub/src/storage/updates/writer.ts';
import { persist, privateDirectory, readSmall } from '../updates/trust.ts';

export type ClusterNodeRole = 'coordinator' | 'node' | 'standalone';

export interface ClusterNodeLeaseSnapshot {
  readonly nodeId: string;
  readonly role: ClusterNodeRole;
  readonly online: boolean;
  readonly protocol: number;
  readonly activeLeases: readonly string[];
  readonly movableLeases: readonly string[];
  readonly singleCopyWorkloads: readonly string[];
  readonly exclusiveRadios: readonly string[];
}

export interface NodeUpdateOutcome {
  readonly ok: boolean;
  readonly status: 'committed' | 'rolled_back' | 'recovery_required';
  readonly buildId?: string;
  readonly releaseId?: string;
  readonly error?: string;
}

export interface ClusterRolloutPort {
  inspectNode(nodeId: string): Promise<ClusterNodeLeaseSnapshot>;
  drainNode(
    nodeId: string,
  ): Promise<{ readonly drained: boolean; readonly remainingLeases: readonly string[] }>;
  applyNodeUpdate(nodeId: string): Promise<NodeUpdateOutcome>;
  verifyClusterRejoin(
    nodeId: string,
    expected: { readonly buildId: string; readonly releaseId: string },
  ): Promise<boolean>;
}

export interface ClusterNodeRolloutRecord {
  readonly nodeId: string;
  readonly role: ClusterNodeRole;
  readonly state: 'pending' | 'updated' | 'paused' | 'failed';
  readonly reason?: string;
  readonly buildId?: string;
  readonly releaseId?: string;
}

export interface ClusterRolloutState {
  readonly rolloutId: string;
  readonly targetBuildId: string;
  readonly targetReleaseId: string;
  readonly status: 'running' | 'completed' | 'paused' | 'halted';
  readonly pausedNodeId?: string;
  readonly haltReason?: string;
  readonly nodes: readonly ClusterNodeRolloutRecord[];
}

export interface ClusterRolloutOptions {
  readonly stateDir: string;
  readonly port: ClusterRolloutPort;
  readonly minProtocol?: number;
  readonly maxProtocol?: number;
  readonly allowSingleCopyInterruption?: boolean;
}

export class RollingClusterUpdater {
  private readonly stateDir: string;
  private readonly port: ClusterRolloutPort;
  private readonly minProtocol: number;
  private readonly maxProtocol: number;
  private readonly allowSingleCopyInterruption: boolean;
  private activeNodeId?: string;

  constructor(options: ClusterRolloutOptions) {
    this.stateDir = options.stateDir;
    privateDirectory(this.stateDir);
    this.port = options.port;
    this.minProtocol = options.minProtocol ?? 1;
    this.maxProtocol = options.maxProtocol ?? 1;
    this.allowSingleCopyInterruption = options.allowSingleCopyInterruption ?? false;
  }

  private stateFile(): string {
    return join(this.stateDir, 'rollout.json');
  }

  loadState(): ClusterRolloutState | undefined {
    const file = this.stateFile();
    if (!existsSync(file)) return undefined;
    const saved = parseCanonical(readSmall(file, true));
    if (!saved || typeof saved !== 'object' || !('rolloutId' in saved))
      throw new Error('corrupt-rollout-state');
    return saved as ClusterRolloutState;
  }

  private save(state: ClusterRolloutState): void {
    const clean = JSON.parse(JSON.stringify(state)) as ClusterRolloutState;
    persist(this.stateFile(), clean);
  }

  async start(params: {
    readonly nodeIds: readonly string[];
    readonly targetBuildId: string;
    readonly targetReleaseId: string;
  }): Promise<ClusterRolloutState> {
    if (!params.nodeIds.length) throw new Error('no-cluster-nodes');
    if (new Set(params.nodeIds).size !== params.nodeIds.length)
      throw new Error('duplicate-node-id');

    return this.runLocked(async () => {
      const existing = this.loadState();
      if (existing && existing.status === 'running') throw new Error('rollout-already-running');

      const snapshots: ClusterNodeLeaseSnapshot[] = [];
      for (const nodeId of params.nodeIds) {
        snapshots.push(await this.port.inspectNode(nodeId));
      }
      // Secondaries/workers always roll before the coordinator.
      const ordered = [...snapshots].sort((a, b) => {
        const rank = (role: ClusterNodeRole) =>
          role === 'node' ? 0 : role === 'standalone' ? 1 : 2;
        return rank(a.role) - rank(b.role) || a.nodeId.localeCompare(b.nodeId);
      });

      const initial: ClusterRolloutState = {
        rolloutId: randomUUID(),
        targetBuildId: params.targetBuildId,
        targetReleaseId: params.targetReleaseId,
        status: 'running',
        nodes: ordered.map((s) => ({ nodeId: s.nodeId, role: s.role, state: 'pending' })),
      };
      this.save(initial);
      return this.advance(initial);
    });
  }

  async resume(): Promise<ClusterRolloutState> {
    return this.runLocked(async () => {
      const current = this.loadState();
      if (!current) throw new Error('no-rollout-to-resume');
      if (current.status === 'completed') return current;
      if (current.status === 'halted') throw new Error('rollout-halted-requires-reset');
      const resumed: ClusterRolloutState = {
        ...current,
        status: 'running',
        pausedNodeId: undefined,
        haltReason: undefined,
        nodes: current.nodes.map((n) =>
          n.state === 'paused' ? { nodeId: n.nodeId, role: n.role, state: 'pending' } : n,
        ),
      };
      this.save(resumed);
      return this.advance(resumed);
    });
  }

  private async runLocked<T>(action: () => Promise<T>): Promise<T> {
    const release = await reserveUpdateWriter(join(this.stateDir, 'cluster-rollout.sqlite'));
    try {
      return await action();
    } finally {
      await release();
    }
  }

  private async advance(state: ClusterRolloutState): Promise<ClusterRolloutState> {
    const records: ClusterNodeRolloutRecord[] = [...state.nodes];

    for (let i = 0; i < records.length; i++) {
      const rec = records[i];
      if (rec.state === 'updated') continue;
      if (this.activeNodeId) throw new Error('concurrent-node-rollout-invariant-violated');
      this.activeNodeId = rec.nodeId;
      try {
        const snap = await this.port.inspectNode(rec.nodeId);
        if (!snap.online) {
          return this.halt(state, records, i, 'node-offline');
        }
        if (snap.protocol < this.minProtocol || snap.protocol > this.maxProtocol) {
          return this.halt(state, records, i, 'incompatible-peer-protocol');
        }

        const hasUnmovable = snap.singleCopyWorkloads.length > 0 || snap.exclusiveRadios.length > 0;
        if (hasUnmovable && !this.allowSingleCopyInterruption) {
          return this.pause(state, records, i, 'single-copy-workload-or-radio-lease');
        }

        const movableSet = new Set(snap.movableLeases);
        const nonMovableLeases = snap.activeLeases.filter((lease) => !movableSet.has(lease));
        if (nonMovableLeases.length > 0 && !this.allowSingleCopyInterruption) {
          return this.pause(state, records, i, 'active-non-movable-lease');
        }

        if (snap.movableLeases.length > 0) {
          const drained = await this.port.drainNode(rec.nodeId);
          const afterDrain = await this.port.inspectNode(rec.nodeId);
          if (
            !drained.drained ||
            drained.remainingLeases.length > 0 ||
            (afterDrain.activeLeases.length > 0 && !this.allowSingleCopyInterruption)
          ) {
            return this.pause(state, records, i, 'lease-drain-incomplete');
          }
        }

        const outcome = await this.port.applyNodeUpdate(rec.nodeId);
        if (
          !outcome.ok ||
          outcome.status !== 'committed' ||
          outcome.buildId !== state.targetBuildId ||
          outcome.releaseId !== state.targetReleaseId
        ) {
          return this.halt(state, records, i, outcome.error ?? 'node-update-' + outcome.status);
        }

        const rejoined = await this.port.verifyClusterRejoin(rec.nodeId, {
          buildId: state.targetBuildId,
          releaseId: state.targetReleaseId,
        });
        if (!rejoined) {
          return this.halt(state, records, i, 'cluster-rejoin-verification-failed');
        }

        records[i] = {
          nodeId: rec.nodeId,
          role: rec.role,
          state: 'updated',
          buildId: outcome.buildId,
          releaseId: outcome.releaseId,
        };
        this.save({ ...state, status: 'running', nodes: records });
      } finally {
        this.activeNodeId = undefined;
      }
    }

    const done: ClusterRolloutState = {
      ...state,
      status: 'completed',
      pausedNodeId: undefined,
      haltReason: undefined,
      nodes: records,
    };
    this.save(done);
    return done;
  }

  private pause(
    state: ClusterRolloutState,
    records: ClusterNodeRolloutRecord[],
    index: number,
    reason: string,
  ): ClusterRolloutState {
    const rec = records[index];
    records[index] = { nodeId: rec.nodeId, role: rec.role, state: 'paused', reason };
    const paused: ClusterRolloutState = {
      ...state,
      status: 'paused',
      pausedNodeId: rec.nodeId,
      haltReason: reason,
      nodes: records,
    };
    this.save(paused);
    return paused;
  }

  private halt(
    state: ClusterRolloutState,
    records: ClusterNodeRolloutRecord[],
    index: number,
    reason: string,
  ): ClusterRolloutState {
    const rec = records[index];
    records[index] = { nodeId: rec.nodeId, role: rec.role, state: 'failed', reason };
    const halted: ClusterRolloutState = {
      ...state,
      status: 'halted',
      haltReason: reason,
      nodes: records,
    };
    this.save(halted);
    return halted;
  }
}
