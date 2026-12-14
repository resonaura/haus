/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  capabilityEntry,
  parseCapabilityManifest,
  type CapabilityManifest,
} from '@haus/core/capabilities';
import { createNestApp } from '../../src/nest.js';

const TOKEN = 'capability-test-token-0123456789';
const saved = { radios: process.env.HAUS_HUB_RADIOS, matter: process.env.HAUS_MATTER_URL };

describe('GET /api/capabilities on the full Hub composition', () => {
  let app: INestApplication;
  let dir: string;
  let base: string;

  beforeAll(async () => {
    process.env.HAUS_HUB_RADIOS = 'wifi';
    delete process.env.HAUS_MATTER_URL;
    dir = await mkdtemp(join(tmpdir(), 'haus-capabilities-'));
    app = await createNestApp({ dataDirectory: dir, apiToken: TOKEN });
    await app.listen(0, '127.0.0.1');
    base = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await app?.close();
    await rm(dir, { recursive: true, force: true });
    if (saved.radios === undefined) delete process.env.HAUS_HUB_RADIOS;
    else process.env.HAUS_HUB_RADIOS = saved.radios;
    if (saved.matter !== undefined) process.env.HAUS_MATTER_URL = saved.matter;
  });

  const authed = (headers: Record<string, string> = {}) => ({
    headers: { authorization: `Bearer ${TOKEN}`, ...headers },
  });

  it('requires authentication', async () => {
    expect((await fetch(`${base}/api/capabilities`)).status).toBe(401);
  });

  it('serves a parseable manifest derived from the mounted domains', async () => {
    const response = await fetch(`${base}/api/capabilities`, authed());
    expect(response.status).toBe(200);
    const manifest = parseCapabilityManifest(await response.json());
    if (!manifest) throw new Error('manifest_rejected');
    expect(manifest.revisionMatches).toBe(true);
    expect(response.headers.get('etag')).toBe(`"${manifest.revision}"`);
    expect(manifest.hub.firmwareVersion).toMatch(/^\d+\.\d+\.\d+/);
    for (const id of ['hub.core', 'home.rooms', 'automation.execute', 'camera.live'] as const) {
      expect(capabilityEntry(manifest, id)?.state, id).toBe('available');
    }
    expect(capabilityEntry(manifest, 'protocol.matter.controller')?.state).toBe('unconfigured');
    expect(capabilityEntry(manifest, 'radio.bluetooth')?.state).toBe('hardware-missing');
    expect(capabilityEntry(manifest, 'protocol.homekit.ble')?.state).toBe('hardware-missing');
    // No native Zigbee stack in the Hub process yet: absent regardless of radios.
    expect(capabilityEntry(manifest, 'protocol.zigbee')?.state).toBe('not-compiled');
    expect(capabilityEntry(manifest, 'remote.ir.receive')).toMatchObject({
      state: 'client-assisted',
      provider: { kind: 'client' },
    });
    expect(capabilityEntry(manifest, 'protocol.matter.bridge')?.state).toBe('not-compiled');
  });

  it('answers 304 for an unchanged revision', async () => {
    const first = await fetch(`${base}/api/capabilities`, authed());
    const etag = first.headers.get('etag') ?? '';
    const again = await fetch(`${base}/api/capabilities`, authed({ 'if-none-match': etag }));
    expect(again.status).toBe(304);
  });

  it('advertises only the schema and revision in the unauthenticated identity handshake', async () => {
    const manifest = (await (
      await fetch(`${base}/api/capabilities`, authed())
    ).json()) as CapabilityManifest;
    const identity = (await (await fetch(`${base}/api/auth/identity`)).json()) as {
      capabilities?: Record<string, unknown>;
    };
    expect(identity.capabilities).toEqual({
      schema: manifest.schema,
      schemaVersion: manifest.schemaVersion,
      revision: manifest.revision,
    });
  });

  it('enforces served capabilities on domain routes after authentication (§50.2)', async () => {
    const post = (path: string, init: RequestInit = {}) =>
      fetch(`${base}${path}`, { method: 'POST', ...init });
    // Authentication runs first: an anonymous caller learns nothing about missing capabilities.
    expect((await post('/api/media/bluetooth/scan')).status).toBe(401);
    // No Bluetooth radio on this Hub: Bluetooth audio actions are refused with a typed 409.
    const scan = await post('/api/media/bluetooth/scan', authed());
    expect(scan.status).toBe(409);
    const body = (await scan.json()) as { error?: string; missing?: string[]; revision?: string };
    expect(body.error).toBe('capability_unavailable');
    expect(body.missing).toEqual(['media.bluetoothAudio']);
    expect(body.revision).toMatch(/^[0-9a-f]+$/);
    // Matter controller is unconfigured: node removal is refused instead of failing deep inside.
    const matter = await fetch(`${base}/api/matter/nodes/1`, { method: 'DELETE', ...authed() });
    expect(matter.status).toBe(409);
    // Served capabilities stay reachable, and status reads are not gated by the radio.
    expect((await fetch(`${base}/api/media/bluetooth`, authed())).status).not.toBe(409);
    expect((await fetch(`${base}/api/cameras`, authed())).status).toBe(200);
    expect((await fetch(`${base}/api/backups`, authed())).status).not.toBe(409);
  });
});
