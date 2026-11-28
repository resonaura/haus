/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { chmodSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export interface OffThreadCameraSnapshotResult {
  readonly filePath: string;
  readonly mime: string;
  readonly receivedAt: number;
  readonly capturedAt: number;
  readonly fresh: boolean;
}

interface WorkerRequest {
  readonly id: number;
  readonly baseUrl: string;
  readonly token: string;
  readonly entityId: string;
  readonly outPath: string;
  readonly tmpPath: string;
}

interface WorkerResponse {
  readonly id: number;
  readonly ok: boolean;
  readonly status?: number;
  readonly error?: string;
  readonly mime?: string;
  readonly receivedAt?: number;
  readonly capturedAt?: number;
  readonly fresh?: boolean;
}

const WORKER_SOURCE = `
import { renameSync, rmSync, writeFileSync } from 'node:fs';

const SNAPSHOT_LIMIT = 6 * 1024 * 1024;

function validImage(bytes, mime) {
  if (mime === 'image/jpeg') {
    return (
      bytes.length >= 4 &&
      bytes[0] === 255 &&
      bytes[1] === 216 &&
      bytes[bytes.length - 2] === 255 &&
      bytes[bytes.length - 1] === 217
    );
  }
  if (mime === 'image/png') {
    return (
      bytes.length >= 8 &&
      bytes[0] === 137 &&
      bytes[1] === 80 &&
      bytes[2] === 78 &&
      bytes[3] === 71 &&
      bytes[4] === 13 &&
      bytes[5] === 10 &&
      bytes[6] === 26 &&
      bytes[7] === 10
    );
  }
  if (mime === 'image/webp') {
    return (
      bytes.length >= 12 &&
      bytes[0] === 82 && bytes[1] === 73 && bytes[2] === 70 && bytes[3] === 70 &&
      bytes[8] === 87 && bytes[9] === 69 && bytes[10] === 66 && bytes[11] === 80
    );
  }
  return false;
}

self.onmessage = async (ev) => {
  const req = ev.data;
  try {
    const res = await fetch(req.baseUrl + '/api/cameras/' + encodeURIComponent(req.entityId) + '/snapshot', {
      headers: { authorization: 'Bearer ' + req.token },
      redirect: 'error',
      signal: AbortSignal.timeout(20000),
    });
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      self.postMessage({ id: req.id, ok: false, status: res.status, error: 'http_' + res.status });
      return;
    }
    const mime = (res.headers.get('content-type') || '').split(';')[0] || '';
    const declared = res.headers.get('content-length');
    if (
      (mime !== 'image/jpeg' && mime !== 'image/png' && mime !== 'image/webp') ||
      (declared !== null && (!/^\\d+$/.test(declared) || Number(declared) > SNAPSHOT_LIMIT))
    ) {
      await res.body?.cancel().catch(() => undefined);
      self.postMessage({ id: req.id, ok: false, error: 'unsupported_snapshot' });
      return;
    }
    const reader = res.body?.getReader();
    if (!reader) {
      self.postMessage({ id: req.id, ok: false, error: 'empty_snapshot' });
      return;
    }
    const chunks = [];
    let total = 0;
    try {
      while (true) {
        const part = await reader.read();
        if (part.done) break;
        total += part.value.byteLength;
        if (total > SNAPSHOT_LIMIT) throw new Error('snapshot_too_large');
        chunks.push(part.value);
      }
    } catch (err) {
      await reader.cancel().catch(() => undefined);
      throw err;
    } finally {
      reader.releaseLock();
    }
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const c of chunks) {
      merged.set(c, offset);
      offset += c.byteLength;
    }
    if (!validImage(merged, mime)) {
      self.postMessage({ id: req.id, ok: false, error: 'invalid_image' });
      return;
    }
    writeFileSync(req.tmpPath, merged, { mode: 0o600 });
    renameSync(req.tmpPath, req.outPath);
    const receivedAt = Date.now();
    const fresh = res.headers.get('x-haus-snapshot-stale') !== '1';
    const sourceTime = Number(res.headers.get('x-haus-snapshot-captured-at'));
    const capturedAt = sourceTime > 0 && sourceTime <= receivedAt + 5000
      ? sourceTime
      : (fresh ? receivedAt : 0);
    self.postMessage({
      id: req.id,
      ok: true,
      mime,
      receivedAt,
      capturedAt,
      fresh,
    });
  } catch (err) {
    try { rmSync(req.tmpPath, { force: true }); } catch {}
    self.postMessage({
      id: req.id,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    });
  }
};
`;

const IS_CAMERA_ID = /^camera\.[a-z0-9_]+$/;

function extForCameraSlot(slot: number): string {
  return `slot${slot}.img`;
}

/**
 * Dedicated Bun Worker client that offloads Hub camera snapshot HTTP streaming,
 * validation, and private file staging off the main UI/JS thread so GPUI's Rust
 * background executor decodes snapshots directly from disk with zero JS base64 churn.
 */
export class GpuiCameraSnapshotWorker {
  private worker: Worker | null = null;
  private blobUrl: string | null = null;
  private cacheDir: string | null = null;
  private nextId = 1;
  private disposed = false;
  private completedCount = 0;
  private readonly slots = new Map<string, number>();
  private readonly inflight = new Map<string, Promise<OffThreadCameraSnapshotResult | null>>();
  private readonly pending = new Map<
    number,
    {
      outPath: string;
      resolve: (res: WorkerResponse) => void;
    }
  >();

  get supported(): boolean {
    return (
      !this.disposed &&
      typeof globalThis.Worker === 'function' &&
      typeof URL.createObjectURL === 'function' &&
      typeof Blob === 'function'
    );
  }

  get completedSnapshots(): number {
    return this.completedCount;
  }

  private ensureStarted(): boolean {
    if (this.disposed) return false;
    if (this.worker && this.cacheDir) return true;
    if (!this.supported) return false;
    try {
      const dir = mkdtempSync(join(tmpdir(), 'haus-gpui-cam-'));
      chmodSync(dir, 0o700);
      const url = URL.createObjectURL(new Blob([WORKER_SOURCE], { type: 'text/javascript' }));
      const worker = new Worker(url);
      worker.onmessage = (ev: MessageEvent<WorkerResponse>) => {
        const msg = ev.data;
        const waiter = this.pending.get(msg.id);
        if (!waiter) return;
        this.pending.delete(msg.id);
        waiter.resolve(msg);
      };
      worker.onerror = () => {
        for (const [, waiter] of this.pending) {
          waiter.resolve({ id: 0, ok: false, error: 'worker_error' });
        }
        this.pending.clear();
      };
      this.cacheDir = dir;
      this.blobUrl = url;
      this.worker = worker;
      return true;
    } catch {
      this.dispose();
      return false;
    }
  }

  fetchSnapshot(
    baseUrl: string,
    token: string,
    homeId: string,
    entityId: string,
  ): Promise<OffThreadCameraSnapshotResult | null> {
    if (!IS_CAMERA_ID.test(entityId) || !this.ensureStarted() || !this.worker || !this.cacheDir) {
      return Promise.resolve(null);
    }
    const key = `${homeId}\0${entityId}`;
    const existing = this.inflight.get(key);
    if (existing) return existing;
    if (this.inflight.size >= 8) return Promise.resolve(null);

    const nextSlot = ((this.slots.get(key) ?? 0) + 1) % 3;
    this.slots.set(key, nextSlot);
    const safeName = entityId.replace(/[^a-z0-9_.-]/gi, '_');
    const safeHome = homeId.replace(/[^a-z0-9_.-]/gi, '_').slice(0, 24);
    const outPath = join(this.cacheDir, `${safeHome}-${safeName}-${extForCameraSlot(nextSlot)}`);
    const tmpPath = `${outPath}.part`;
    const id = this.nextId++;
    const worker = this.worker;

    const task = new Promise<OffThreadCameraSnapshotResult | null>((resolve) => {
      this.pending.set(id, {
        outPath,
        resolve: (res) => {
          if (!res.ok || !res.mime) {
            resolve(null);
            return;
          }
          this.completedCount += 1;
          resolve({
            filePath: outPath,
            mime: res.mime,
            receivedAt: res.receivedAt ?? Date.now(),
            capturedAt: res.capturedAt ?? 0,
            fresh: Boolean(res.fresh),
          });
        },
      });
      const req: WorkerRequest = {
        id,
        baseUrl: baseUrl.replace(/\/+$/, ''),
        token,
        entityId,
        outPath,
        tmpPath,
      };
      worker.postMessage(req);
    }).finally(() => {
      this.inflight.delete(key);
    });

    this.inflight.set(key, task);
    return task;
  }

  dispose(): void {
    this.disposed = true;
    for (const [, waiter] of this.pending) {
      waiter.resolve({ id: 0, ok: false, error: 'disposed' });
    }
    this.pending.clear();
    this.inflight.clear();
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    if (this.blobUrl) {
      URL.revokeObjectURL(this.blobUrl);
      this.blobUrl = null;
    }
    if (this.cacheDir) {
      rmSync(this.cacheDir, { recursive: true, force: true });
      this.cacheDir = null;
    }
  }
}

let sharedWorker: GpuiCameraSnapshotWorker | null = null;
let exitHookRegistered = false;

export function getSharedGpuiCameraSnapshotWorker(): GpuiCameraSnapshotWorker {
  if (!sharedWorker) {
    sharedWorker = new GpuiCameraSnapshotWorker();
    if (!exitHookRegistered) {
      exitHookRegistered = true;
      process.once('exit', () => {
        sharedWorker?.dispose();
        sharedWorker = null;
      });
    }
  }
  return sharedWorker;
}

export function disposeSharedGpuiCameraSnapshotWorker(): void {
  sharedWorker?.dispose();
  sharedWorker = null;
}
