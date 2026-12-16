/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { CameraSnapshotCache } from './camera-snapshot-cache';
import { safeStorage } from 'electron';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { isRecord, normalizeServerUrl, validatePreferences } from '@haus/host/validation';
import { validateSessionCredentials, type ClientSessionCredentials } from '@haus/core/auth';
import type { KeyValuePersistence } from '@haus/core/sync';

export interface StoredSession {
  url: string;
  name: string;
  clientId: string;
  refreshToken: string;
}

export class SecureStore {
  private sessionWrite: Promise<void> = Promise.resolve();
  private preferenceWrite: Promise<void> = Promise.resolve();
  private cameraAccessWrite: Promise<void> = Promise.resolve();
  private homeWrite: Promise<void> = Promise.resolve();
  private syncWrite: Promise<void> = Promise.resolve();
  readonly cameraSnapshots: CameraSnapshotCache;
  readonly syncKv: KeyValuePersistence;
  constructor(private readonly directory: string) {
    this.cameraSnapshots = new CameraSnapshotCache(join(directory, 'camera-cache'));
    this.syncKv = {
      getItem: (key) => this.loadSyncKvItem(key),
      setItem: (key, value) => this.saveSyncKvItem(key, value),
      removeItem: (key) => this.removeSyncKvItem(key),
    };
  }

  assertAvailable(): void {
    if (
      !safeStorage.isEncryptionAvailable() ||
      (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text')
    ) {
      throw new Error(
        'Secure system storage is unavailable. Unlock your system keychain and try again.',
      );
    }
  }

  async loadSession(): Promise<StoredSession | null> {
    const buffer = await this.readOptional('session.enc');
    if (!buffer) return null;
    this.assertAvailable();
    try {
      const value: unknown = JSON.parse(safeStorage.decryptString(buffer));
      if (
        !isRecord(value) ||
        typeof value.url !== 'string' ||
        typeof value.name !== 'string' ||
        typeof value.clientId !== 'string' ||
        typeof value.refreshToken !== 'string' ||
        !value.refreshToken
      )
        throw new Error('Invalid encrypted session.');
      return {
        url: normalizeServerUrl(value.url),
        name: value.name,
        clientId: value.clientId,
        refreshToken: value.refreshToken,
      };
    } catch {
      throw new Error('The saved session could not be unlocked. Disconnect and sign in again.');
    }
  }

  async saveSession(value: StoredSession): Promise<void> {
    this.assertAvailable();
    const encrypted = safeStorage.encryptString(JSON.stringify(value));
    const write = this.sessionWrite
      .catch(() => undefined)
      .then(() => this.writeAtomic('session.enc', encrypted));
    this.sessionWrite = write;
    await write;
  }

  async clearSession(): Promise<void> {
    const write = this.sessionWrite
      .catch(() => undefined)
      .then(() => rm(join(this.directory, 'session.enc'), { force: true }));
    this.sessionWrite = write;
    await write;
    await this.cameraAccessWrite.catch(() => {});
    await rm(join(this.directory, 'camera-access.enc'), { force: true });
    await this.homeWrite.catch(() => {});
    await rm(join(this.directory, 'home-cache.enc'), { force: true });
    await this.syncWrite.catch(() => {});
    await rm(join(this.directory, 'sync-replicas.enc'), { force: true });
  }

  async loadHubSession(): Promise<ClientSessionCredentials | null> {
    const buffer = await this.readOptional('hub-session.enc');
    if (!buffer) return null;
    this.assertAvailable();
    try {
      const value: unknown = JSON.parse(safeStorage.decryptString(buffer));
      const validated = validateSessionCredentials(value);
      if (!validated) throw new Error('Invalid encrypted Hub session.');
      return validated;
    } catch {
      throw new Error(
        'The saved Hub session could not be unlocked. Re-authenticate with your Hub.',
      );
    }
  }

  async saveHubSession(value: ClientSessionCredentials): Promise<void> {
    this.assertAvailable();
    const encrypted = safeStorage.encryptString(JSON.stringify(value));
    const write = this.sessionWrite
      .catch(() => undefined)
      .then(() => this.writeAtomic('hub-session.enc', encrypted));
    this.sessionWrite = write;
    await write;
  }

  async clearHubSession(): Promise<void> {
    const write = this.sessionWrite
      .catch(() => undefined)
      .then(() => rm(join(this.directory, 'hub-session.enc'), { force: true }));
    this.sessionWrite = write;
    await write;
    await this.syncWrite.catch(() => {});
    await rm(join(this.directory, 'sync-replicas.enc'), { force: true });
  }

  async loadHomeCache(): Promise<unknown> {
    const bytes = await this.readOptional('home-cache.enc');
    if (!bytes) return null;
    this.assertAvailable();
    if (bytes.length > 8_000_000) throw Error('Invalid home cache.');
    return JSON.parse(safeStorage.decryptString(bytes));
  }
  async saveHomeCache(value: unknown): Promise<void> {
    this.assertAvailable();
    const text = JSON.stringify(value);
    if (text.length > 6_000_000) throw Error('Home cache is too large.');
    const encrypted = safeStorage.encryptString(text);
    const task = this.homeWrite
      .catch(() => {})
      .then(() => this.writeAtomic('home-cache.enc', encrypted));
    this.homeWrite = task;
    await task;
  }

  private async loadSyncKvMap(): Promise<Record<string, string>> {
    const bytes = await this.readOptional('sync-replicas.enc');
    if (!bytes || bytes.length > 8_000_000) return {};
    this.assertAvailable();
    try {
      const parsed: unknown = JSON.parse(safeStorage.decryptString(bytes));
      if (!isRecord(parsed)) return {};
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(parsed)) {
        if (typeof v === 'string') out[k] = v;
      }
      return out;
    } catch {
      return {};
    }
  }

  private async loadSyncKvItem(key: string): Promise<string | null> {
    await this.syncWrite.catch(() => {});
    const map = await this.loadSyncKvMap();
    return map[key] ?? null;
  }

  private async saveSyncKvItem(key: string, value: string): Promise<void> {
    this.assertAvailable();
    const task = this.syncWrite
      .catch(() => {})
      .then(async () => {
        const map = await this.loadSyncKvMap();
        map[key] = value;
        const text = JSON.stringify(map);
        if (text.length > 6_000_000) throw new Error('Sync replica cache is too large.');
        await this.writeAtomic('sync-replicas.enc', safeStorage.encryptString(text));
      });
    this.syncWrite = task;
    await task;
  }

  private async removeSyncKvItem(key: string): Promise<void> {
    const task = this.syncWrite
      .catch(() => {})
      .then(async () => {
        const map = await this.loadSyncKvMap();
        if (!(key in map)) return;
        delete map[key];
        if (Object.keys(map).length === 0) {
          await rm(join(this.directory, 'sync-replicas.enc'), { force: true });
          return;
        }
        this.assertAvailable();
        await this.writeAtomic('sync-replicas.enc', safeStorage.encryptString(JSON.stringify(map)));
      });
    this.syncWrite = task;
    await task;
  }

  async loadCameraAccess(): Promise<unknown> {
    const bytes = await this.readOptional('camera-access.enc');
    if (!bytes) return null;
    this.assertAvailable();
    if (bytes.length > 2_000_000) throw Error('Invalid camera access cache.');
    return JSON.parse(safeStorage.decryptString(bytes));
  }
  async saveCameraAccess(
    scope: string,
    clientId: string,
    cameraId: string,
    routes: unknown,
  ): Promise<void> {
    this.assertAvailable();
    const task = this.cameraAccessWrite
      .catch(() => {})
      .then(async () => {
        const previous = await this.loadCameraAccess().catch(() => null);
        const cameras =
          isRecord(previous) && previous.scope === scope && isRecord(previous.cameras)
            ? { ...previous.cameras }
            : {};
        cameras[cameraId] = routes;
        if (Object.keys(cameras).length > 64) delete cameras[Object.keys(cameras)[0]];
        const text = JSON.stringify({ scope, clientId, cameras });
        if (text.length > 1_000_000) throw Error('Camera access cache is too large.');
        await this.writeAtomic('camera-access.enc', safeStorage.encryptString(text));
      });
    this.cameraAccessWrite = task;
    await task;
  }

  async getPreferences(): Promise<Record<string, unknown>> {
    const buffer = await this.readOptional('preferences.json');
    if (!buffer) return {};
    try {
      return validatePreferences(JSON.parse(buffer.toString('utf8')));
    } catch {
      return {};
    }
  }

  async setPreferences(patch: Record<string, unknown>): Promise<void> {
    const safePatch = validatePreferences(patch);
    const write = this.preferenceWrite
      .catch(() => undefined)
      .then(async () => {
        const current = await this.getPreferences();
        await this.writeAtomic(
          'preferences.json',
          JSON.stringify(validatePreferences({ ...current, ...safePatch }), null, 2),
        );
      });
    this.preferenceWrite = write;
    await write;
  }

  private async readOptional(name: string): Promise<Buffer | null> {
    try {
      return await readFile(join(this.directory, name));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  }

  private async writeAtomic(name: string, contents: Buffer | string): Promise<void> {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const temporary = join(this.directory, `.${name}.${randomUUID()}.tmp`);
    try {
      await writeFile(temporary, contents, { mode: 0o600, flag: 'wx' });
      await rename(temporary, join(this.directory, name));
    } finally {
      await rm(temporary, { force: true });
    }
  }
}
