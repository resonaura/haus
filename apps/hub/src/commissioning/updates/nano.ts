/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { request } from 'node:http';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import type { UnifiedUpdateItem, UnifiedUpdatesResponse } from './types.js';

const namePattern = /^[a-zA-Z0-9][a-zA-Z0-9._+-]{0,63}$/;
const uuid = /^[a-f0-9-]{36}$/;
function record(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export interface NanoOperation {
  operationId: string;
  releaseId: string;
  revision: number;
  phase: string;
}

// Explicit Dev-only adapter. No URL, port, token or socket path comes from a
// client, discovery response or update bundle. The simulator verifies the release.
export class DevNanoUpdates {
  private readonly targets = new Map<string, string>();
  constructor() {
    if (process.env.NODE_ENV !== 'development' || !process.env.HAUS_DEV_NANO_DIRS) return;
    for (const dir of process.env.HAUS_DEV_NANO_DIRS.split(',')) {
      const name = basename(dir);
      if (
        resolve(dir) !== dir ||
        !namePattern.test(name) ||
        this.targets.has(name) ||
        this.targets.size >= 8
      )
        throw new Error('invalid-dev-target');
      this.targets.set(name, dir);
    }
  }
  private async call(name: string, path: string, id?: string): Promise<unknown> {
    const dir = this.targets.get(name);
    if (!dir || realpathSync(dir) !== dir) throw new Error('unavailable-dev-target');
    const tokenFile = join(dir, 'token'),
      socketPath = join(dir, 'api.sock');
    const folder = lstatSync(dir),
      secret = lstatSync(tokenFile),
      socket = lstatSync(socketPath);
    if (
      !folder.isDirectory() ||
      !secret.isFile() ||
      secret.size !== 64 ||
      secret.nlink !== 1 ||
      !socket.isSocket() ||
      [folder, secret, socket].some((stat) => stat.uid !== process.getuid?.()) ||
      (folder.mode | secret.mode) & 0o077
    )
      throw new Error('invalid-dev-target');
    const token = readFileSync(tokenFile, 'utf8');
    if (!/^[0-9a-f]{64}$/.test(token)) throw new Error('invalid-dev-token');
    const abort = AbortSignal.timeout(5000);
    return new Promise((accept, reject) => {
      const req = request(
        {
          socketPath,
          path,
          method: id ? 'POST' : 'GET',
          headers: { Authorization: 'Bearer ' + token },
          signal: abort,
        },
        (response) => {
          let size = 0;
          const parts: Buffer[] = [];
          response.on('data', (data: Buffer) => {
            size += data.length;
            if (size > 65536) response.destroy(new Error('reply-too-large'));
            else parts.push(data);
          });
          response.once('error', reject);
          response.once('end', () => {
            if (![200, 202].includes(response.statusCode ?? 0))
              return reject(new Error('rejected'));
            try {
              accept(JSON.parse(Buffer.concat(parts).toString('utf8')));
            } catch {
              reject(new Error('invalid-reply'));
            }
          });
        },
      );
      req.once('error', reject);
      req.end(id ? JSON.stringify({ id }) : undefined);
    });
  }
  private async item(name: string, checkedAt: string): Promise<UnifiedUpdateItem> {
    const data = await this.call(name, '/api/updates');
    if (!record(data) || !Array.isArray(data.items) || data.items.length !== 1)
      throw new Error('invalid-items');
    const item: unknown = data.items[0];
    if (!record(item) || typeof item.id !== 'string') throw new Error('invalid-item');
    const releasePrefix = item.id.startsWith('nano:' + name + ':mini-')
      ? 'nano:' + name + ':mini-'
      : 'nano:' + name + ':nano-';
    if (
      !item.id.startsWith(releasePrefix) ||
      !uuid.test(item.id.slice(releasePrefix.length)) ||
      typeof item.latestVersion !== 'string' ||
      typeof item.installedVersion !== 'string' ||
      !record(item.release) ||
      item.release.simulated !== true ||
      item.release.domain !== 'dev' ||
      !Array.isArray(item.release.parts) ||
      item.release.parts.length > 3 ||
      !item.release.parts.every(
        (part: unknown) =>
          record(part) &&
          typeof part.hardware === 'string' &&
          typeof part.abi === 'number' &&
          typeof part.sha256 === 'string',
      ) ||
      typeof item.release.buildId !== 'string' ||
      typeof item.release.channel !== 'string' ||
      typeof item.release.commit !== 'string' ||
      typeof item.release.board !== 'string' ||
      typeof item.release.sequence !== 'number' ||
      typeof item.release.keyGeneration !== 'number' ||
      typeof item.release.bytes !== 'number' ||
      typeof item.release.verified !== 'boolean'
    )
      throw new Error('invalid-simulation');
    const status = item.updateStatus;
    const op =
      typeof item.operationId === 'string' && uuid.test(item.operationId)
        ? 'nano:' + name + ':' + item.operationId
        : undefined;
    return {
      checkedAt,
      id: item.id,
      category: 'firmware',
      domain: 'haus-nano',
      title: 'Simulated Nano · ' + name,
      installedVersion: item.installedVersion,
      latestVersion: item.latestVersion,
      updateAvailable: item.updateAvailable === true,
      canInstall:
        item.canInstall === true && item.release.verified === true && item.updateAvailable === true,
      compatibility: item.compatibility === 'verified' ? 'verified' : 'unknown',
      releaseSummary: typeof item.releaseSummary === 'string' ? item.releaseSummary : undefined,
      operationId: op,
      updateRevision: typeof item.updateRevision === 'number' ? item.updateRevision : undefined,
      updateStatus:
        status === 'running' ||
        status === 'completed' ||
        status === 'failed' ||
        status === 'interrupted'
          ? status
          : undefined,
      updatePhase: typeof item.updatePhase === 'string' ? item.updatePhase : undefined,
      updateErrorCode: typeof item.updateErrorCode === 'string' ? item.updateErrorCode : undefined,
      release: {
        simulated: true,
        domain: 'dev',
        channel: item.release.channel,
        buildId: item.release.buildId,
        commit: item.release.commit,
        sequence: item.release.sequence,
        keyGeneration: item.release.keyGeneration,
        board: item.release.board,
        bytes: item.release.bytes,
        verified: item.release.verified,
        parts: item.release.parts.map((part) => ({
          hardware: part.hardware,
          abi: part.abi,
          sha256: part.sha256,
        })),
      },
    };
  }
  async merge(base: UnifiedUpdatesResponse): Promise<UnifiedUpdatesResponse> {
    if (!this.targets.size) return base;
    const checkedAt = new Date().toISOString();
    const extra = await Promise.all(
      [...this.targets.keys()].map(async (name): Promise<UnifiedUpdateItem> => {
        try {
          return await this.item(name, checkedAt);
        } catch {
          return {
            id: 'nano:' + name + ':unavailable',
            domain: 'haus-nano',
            title: 'Simulated Nano · ' + name,
            category: 'firmware',
            checkedAt,
            installedVersion: 'unknown',
            latestVersion: 'unknown',
            canInstall: false,
            updateAvailable: false,
            compatibility: 'unknown',
            updateStatus: 'interrupted',
            updatePhase: 'unavailable',
            releaseSummary: 'Cannot reach the enrolled simulator.',
          };
        }
      }),
    );
    const items = [...extra, ...base.items];
    return {
      ...base,
      items,
      total: items.length,
      availableCount: items.filter((i) => i.updateAvailable).length,
    };
  }
  private decode(name: string, data: unknown): NanoOperation {
    if (
      !record(data) ||
      typeof data.operationId !== 'string' ||
      !uuid.test(data.operationId) ||
      typeof data.phase !== 'string' ||
      typeof data.revision !== 'number' ||
      typeof data.releaseId !== 'string'
    )
      throw new Error('invalid-operation');
    return {
      operationId: 'nano:' + name + ':' + data.operationId,
      releaseId: data.releaseId,
      revision: data.revision,
      phase: data.phase,
    };
  }
  async install(id: string) {
    const name = id.split(':')[1];
    const item = await this.item(name, new Date().toISOString());
    if (item.id !== id || !item.canInstall) throw new Error('not-installable');
    return this.decode(name, await this.call(name, '/api/updates/install', id));
  }
  async operation(id: string) {
    const [, name, ref] = id.split(':');
    if (!uuid.test(ref) || id !== 'nano:' + name + ':' + ref) return;
    const op = this.decode(name, await this.call(name, '/api/updates/operations/' + ref));
    if (op.operationId === id) return op;
  }
}
