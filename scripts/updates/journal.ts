/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, statfs } from 'node:fs/promises';
import {
  canonical,
  identifier,
  parseCanonical,
  planRelease,
  type ReleaseInventory,
  type ReleaseManifest,
  type ReleasePart,
} from '../../packages/core/src/protocol/releases.ts';
import { checkPart, importBundle, verifyBundle } from './bundle.ts';
import {
  digest,
  persist,
  privateDirectory,
  readSmall,
  verifyMetadata,
  type Enrollment,
} from './trust.ts';

export type Phase =
  | 'staged'
  | 'prepared'
  | 'writing'
  | 'activating'
  | 'booting'
  | 'health'
  | 'committed'
  | 'rollback'
  | 'restored'
  | 'recovery'
  | 'cancelled';
export interface Operation {
  operationId: string;
  releaseId: string;
  revision: number;
  phase: Phase;
  index: number;
  order: string[];
  manifestHash: string;
  error?: string;
}
interface State {
  inventory: ReleaseInventory;
  version: string;
  buildId: string;
  active: string;
  floor: number;
  lastTime: number;
  history: Operation[];
  operation?: Operation;
}
export interface UpdateBackend {
  prepare(previous: ReleaseInventory, next: ReleaseManifest): Promise<void>;
  write(part: ReleasePart, dir: string): Promise<void>;
  activate(part: ReleasePart): Promise<void>;
  boot(part: ReleasePart): Promise<void>;
  health(parts: ReleasePart[]): Promise<boolean>;
  rollback(previous: ReleasePart, dir: string): Promise<void>;
}
export const terminal = (phase: Phase) =>
  ['committed', 'restored', 'cancelled', 'recovery'].includes(phase);

// Single writer per enrolled target. Each backend action must tolerate repeating
// the last durable intent after a power loss. Old images stay in their own bundle.
export class UpdateJournal {
  readonly dir: string;
  readonly clock: () => number;
  readonly backend: UpdateBackend;
  readonly trust: () => Enrollment;
  private state: State;
  private running = false;
  constructor(
    dir: string,
    current: ReleaseInventory,
    trust: () => Enrollment,
    backend: UpdateBackend,
    clock: () => number,
  ) {
    privateDirectory(dir);
    this.dir = dir;
    this.trust = trust;
    this.backend = backend;
    this.clock = clock;
    const path = join(dir, 'state.json');
    if (existsSync(path)) {
      const saved = parseCanonical(readSmall(path, true));
      if (!saved || typeof saved !== 'object' || !('inventory' in saved))
        throw new Error('corrupt-state');
      // This protected local file is written solely by persist(), never a bundle entry.
      const state = saved as State;
      if (
        canonical(state.inventory.target) !== canonical(current.target) ||
        state.inventory.domain !== current.domain ||
        state.inventory.product !== current.product
      )
        throw new Error('target-changed');
      this.state = state;
    } else
      this.state = {
        inventory: current,
        version: 'unprovisioned',
        buildId: '',
        active: '',
        lastTime: 0,
        floor: current.sequence,
        history: [],
      };
  }
  snapshot() {
    return structuredClone(this.state);
  }
  private save(next: State) {
    const now = this.clock();
    if (!Number.isSafeInteger(now) || now <= 0 || now < this.state.lastTime)
      throw new Error('untrusted-time');
    next.lastTime = now;
    persist(join(this.dir, 'state.json'), next);
    this.state = next;
  }
  private path(releaseId: string) {
    identifier(releaseId);
    return join(this.dir, 'bundles', releaseId + '.hnb');
  }
  async inspect(dir: string) {
    const { inventory, floor, lastTime } = this.state;
    const now = this.clock();
    if (now < lastTime) throw new Error('untrusted-time');
    const result = await verifyBundle(dir, this.trust(), inventory, now);
    if (result.manifest.sequence <= floor) throw new Error('replay');
    return result;
  }
  async verifyActive(m: ReleaseManifest) {
    const state = this.state;
    if (
      state.active !== m.releaseId ||
      state.buildId !== m.buildId ||
      canonical(state.inventory.parts) !== canonical(m.artifacts) ||
      this.running ||
      (state.operation && !terminal(state.operation.phase))
    )
      return false;
    const healthy = await this.backend.health(state.inventory.parts);
    return healthy && state === this.state && !this.running;
  }
  async begin(source: string, expected?: ReleaseManifest) {
    if (this.running) throw new Error('busy');
    this.running = true;
    try {
      const s = this.state;
      if (s.operation && (!terminal(s.operation.phase) || s.operation.phase === 'recovery'))
        throw new Error('busy-or-recovery');
      const { manifest: m, order, requiredBytes } = await this.inspect(source);
      if (expected && canonical(expected) !== canonical(m)) throw new Error('changed-release');
      const disk = await statfs(this.dir);
      if (disk.bavail * disk.bsize < requiredBytes) throw new Error('disk-full');
      const dest = this.path(m.releaseId);
      if (!existsSync(dest))
        await importBundle(
          source,
          join(this.dir, 'bundles'),
          this.trust(),
          s.inventory,
          this.clock(),
        );
      const staged = await this.inspect(dest);
      if (canonical(staged.manifest) !== canonical(m)) throw new Error('changed-release');
      const operation: Operation = {
        operationId: randomUUID(),
        releaseId: m.releaseId,
        revision: (s.operation?.revision ?? 0) + 1,
        phase: 'staged',
        order,
        index: 0,
        manifestHash: digest(canonical(m)),
      };
      this.save({
        ...s,
        operation,
        history: s.operation ? [...s.history.slice(-15), s.operation] : s.history,
      });
      return structuredClone(operation);
    } finally {
      this.running = false;
    }
  }
  cancel() {
    const op = this.state.operation;
    if (this.running || !op || !['staged', 'prepared'].includes(op.phase))
      throw new Error('too-late');
    this.save({
      ...this.state,
      operation: { ...op, phase: 'cancelled', revision: op.revision + 1 },
    });
  }
  private async previous(role: string) {
    const s = this.state,
      part = s.inventory.parts.find((p) => p.role === role);
    if (!part || !s.active) throw new Error('missing-backup');
    const dir = this.path(s.active);
    await checkPart(dir, part);
    return { part, dir };
  }
  async step() {
    if (this.running) throw new Error('busy');
    const s = this.state,
      op = s.operation;
    if (!op || terminal(op.phase)) throw new Error('not-running');
    this.running = true;
    const move = (phase: Phase, index = op.index, patch: Partial<State> = {}, error = op.error) => {
      const next = { ...op, phase, index, revision: op.revision + 1, ...(error ? { error } : {}) };
      this.save({ ...s, ...patch, operation: next });
      return structuredClone(next);
    };
    try {
      if (op.phase === 'rollback') {
        if (op.index >= 0) {
          const prior = await this.previous(op.order[op.index]);
          await this.backend.rollback(prior.part, prior.dir);
          return move('rollback', op.index - 1);
        }
        return move((await this.backend.health(s.inventory.parts)) ? 'restored' : 'recovery');
      }
      const dir = this.path(op.releaseId);
      const m = verifyMetadata(
        readSmall(join(dir, 'manifest.json')),
        this.trust(),
        s.inventory.domain,
        this.clock(),
      );
      if (digest(canonical(m)) !== op.manifestHash) throw new Error('substitution');
      planRelease(m, s.inventory);
      const part = m.artifacts.find((p) => p.role === op.order[op.index]);
      if (!part) throw new Error('unknown-part');
      switch (op.phase) {
        case 'staged':
          if (s.active) for (const role of op.order) await this.previous(role);
          await this.backend.prepare(s.inventory, m);
          return move('prepared');
        case 'prepared':
          await verifyBundle(dir, this.trust(), s.inventory, this.clock());
          return move('writing', 0, { floor: m.sequence });
        case 'writing':
          await checkPart(dir, part);
          await this.backend.write(part, dir);
          return move('activating');
        case 'activating':
          await this.backend.activate(part);
          return move('booting');
        case 'booting':
          await this.backend.boot(part);
          return op.index + 1 < op.order.length ? move('writing', op.index + 1) : move('health');
        case 'health':
          if (!(await this.backend.health(m.artifacts))) throw new Error('health');
          return move('committed', op.index, {
            active: m.releaseId,
            version: m.version,
            buildId: m.buildId,
            inventory: {
              ...s.inventory,
              version: m.version,
              sequence: m.sequence,
              schema: m.data.next,
              parts: m.artifacts,
            },
          });
        default:
          throw new Error('invalid-phase');
      }
    } catch {
      if (op.phase === 'rollback') return move('recovery', op.index, {}, 'rollback-failed');
      if (op.phase === 'staged' || op.phase === 'prepared')
        return move('cancelled', op.index, {}, 'preflight-failed');
      return move(s.active ? 'rollback' : 'recovery', op.index, {}, 'failed-' + op.phase);
    } finally {
      this.running = false;
    }
  }
}

export class VirtualSlots implements UpdateBackend {
  readonly root: string;
  constructor(root: string) {
    this.root = root;
    privateDirectory(root);
  }
  private slot(part: ReleasePart) {
    identifier(part.role);
    return join(this.root, part.role);
  }
  async prepare(_previous: ReleaseInventory, next: ReleaseManifest) {
    if (
      (next.product !== 'nano' && next.product !== 'mini') ||
      next.domain !== 'dev' ||
      next.data.next !== _previous.schema
    )
      throw new Error('unsupported-backend');
    for (const part of next.artifacts)
      await mkdir(this.slot(part), { recursive: true, mode: 0o700 });
  }
  async write(part: ReleasePart, dir: string) {
    const file = join(this.slot(part), part.sha256);
    if (!existsSync(file)) await checkPart(dir, part, file);
    await checkPart(this.slot(part), part);
  }
  async activate(part: ReleasePart) {
    await checkPart(this.slot(part), part);
    persist(join(this.slot(part), 'active.json'), part.sha256);
  }
  async boot(part: ReleasePart) {
    if (parseCanonical(readSmall(join(this.slot(part), 'active.json'), true)) !== part.sha256)
      throw new Error('wrong-slot');
    await checkPart(this.slot(part), part);
  }
  async health(parts: ReleasePart[]) {
    for (const part of parts) await this.boot(part);
    return true;
  }
  async rollback(part: ReleasePart, dir: string) {
    await this.write(part, dir);
    await this.activate(part);
    await this.boot(part);
  }
}
