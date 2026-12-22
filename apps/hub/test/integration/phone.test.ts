/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/**
 * The phone's own client against a real Hub in this process, with a real lamp on its MQTT broker:
 * pair, open a room, see a live change, switch the light, run a scene, lose the hub, come back.
 * Only the phone's keychain and its WebSocket with headers are stand-ins.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { HausMqttClient } from '@haus/mqtt';
import type { KeyValuePersistence } from '@haus/core/sync';
import type { ClientSessionCredentials } from '@haus/core/auth';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import type { LiveSocketLike } from '../../../../packages/client/src/session/live.js';
import { MobileHubSessionManager } from '../../../mobile/src/auth/hub-session.js';
import { openMobileHub } from '../../../mobile/src/home/hub.js';
import type { MobileHome } from '../../../mobile/src/home/contract.js';
import { createNestApp } from '../../src/nest.js';
import type { MqttService } from '../../src/mqtt/service.js';
import { HAUS_MQTT_SERVICE } from '../../src/mqtt/tokens.js';

/** One phone: what it keeps in the keychain and in its encrypted store survives a restart. */
class Phone {
  credentials: ClientSessionCredentials | null = null;
  readonly stored = new Map<string, string>();
  readonly persistence: KeyValuePersistence = {
    getItem: (key) => this.stored.get(key) ?? null,
    setItem: (key, value) => void this.stored.set(key, value),
    removeItem: (key) => void this.stored.delete(key),
  };
  readonly requests: string[] = [];
  reachable = true;
  private readonly sockets = new Set<WebSocket>();

  manager() {
    return new MobileHubSessionManager({
      storage: {
        loadHubSession: async () => this.credentials,
        saveHubSession: async (value) => {
          this.credentials = value;
        },
        clearHubSession: async () => {
          this.credentials = null;
        },
      },
      fetchFn: this.fetch,
    });
  }

  fetch: typeof fetch = async (input, init) => {
    if (!this.reachable) throw new TypeError('Network request failed');
    this.requests.push(`${init?.method ?? 'GET'} ${new URL(String(input)).pathname}`);
    return fetch(input, init);
  };

  open(manager: MobileHubSessionManager): MobileHome {
    return openMobileHub(manager, undefined, {
      fetchFn: this.fetch,
      persistence: this.persistence,
      pollIntervalMs: 200,
      openLiveSocket: (url, headers) => {
        if (!this.reachable) throw new Error('unreachable');
        const socket = new WebSocket(url, { headers });
        this.sockets.add(socket);
        const like: LiveSocketLike = {
          onopen: null,
          onmessage: null,
          onclose: null,
          onerror: null,
          close: () => socket.terminate(),
        };
        socket.on('open', () => like.onopen?.());
        socket.on('message', (data) => like.onmessage?.({ data: String(data) }));
        socket.on('close', () => like.onclose?.());
        socket.on('error', () => like.onerror?.());
        return like;
      },
    });
  }

  loseNetwork() {
    this.reachable = false;
    for (const socket of this.sockets) socket.terminate();
    this.sockets.clear();
  }
}

describe('a phone and a hub', () => {
  const phone = new Phone();
  let directory: string;
  let app: INestApplication;
  let origin: string;
  let lamp: HausMqttClient;
  const heard: string[] = [];
  let home: MobileHome;
  let manager: MobileHubSessionManager;

  const say = (state: string) =>
    lamp.publish({
      topic: 'desk/state',
      payload: JSON.stringify({ state }),
      qos: 1,
      retain: true,
    });
  const light = () =>
    home.home
      .getSnapshot()
      .snapshot?.states.find(({ attributes }) => attributes.friendly_name === 'Desk lamp');
  const lightId = () => light()?.entity_id ?? '';

  beforeAll(async () => {
    directory = mkdtempSync(join(tmpdir(), 'haus-phone-'));
    app = await createNestApp({
      dataDirectory: directory,
      env: { ...process.env, HAUS_MQTT_PORT: '0', HAUS_MQTT_ALLOW_ANON: 'true' },
    });
    await app.listen(0, '127.0.0.1');
    const address = app.getHttpServer().address();
    origin = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;

    const { broker } = app.get<MqttService>(HAUS_MQTT_SERVICE);
    lamp = new HausMqttClient({ host: '127.0.0.1', port: broker.port, allowAnonymous: true });
    await lamp.connect({ reconnectPeriod: 0 });
    await lamp.subscribe('desk/set', ({ payload }) => {
      const { state } = JSON.parse(payload) as { state: string };
      heard.push(state);
      void say(state);
    });
    await lamp.publish({
      topic: 'homeassistant/light/desk/config',
      payload: JSON.stringify({
        schema: 'json',
        unique_id: 'desk_lamp',
        name: 'Desk lamp',
        command_topic: 'desk/set',
        state_topic: 'desk/state',
        device: { identifiers: ['desk'], name: 'Desk lamp', manufacturer: 'Test' },
      }),
      qos: 1,
      retain: true,
    });
    await say('OFF');
  }, 60_000);

  afterAll(async () => {
    home?.close();
    await lamp?.close();
    await app?.close();
    rmSync(directory, { recursive: true, force: true });
  }, 60_000);

  it('pairs, and opens the home with its room and lamp', async () => {
    manager = phone.manager();
    const paired = await manager.pairWithHub(origin);
    home = phone.open(manager);
    await home.open();
    home.setActive(true);
    expect(home.home.connected).toBe(true);
    expect(home.name).toBe(paired.hubName);
    await vi.waitFor(() => expect(light()?.state).toBe('off'), 5000);
    await home.home.registry.saveRoom('Office');
    await vi.waitFor(
      () =>
        expect(home.home.getSnapshot().snapshot?.areas.map(({ name }) => name)).toContain('Office'),
      5000,
    );
  }, 60_000);

  it('shows a change made at the lamp itself', async () => {
    await say('ON');
    await vi.waitFor(() => expect(light()?.state).toBe('on'), 5000);
  });

  it('switches the lamp once, and knows that it happened', async () => {
    heard.length = 0;
    const command = home.home.controlDevice(lightId(), 'toggle');
    expect(light()?.state).toBe('off');
    await command;
    await vi.waitFor(() => expect(heard).toEqual(['OFF']), 5000);
    await vi.waitFor(
      () => expect(home.home.commands.getSnapshot().at(-1)?.phase).toBe('confirmed'),
      5000,
    );
  });

  it('runs a scene on the hub and does not claim more than the hub said', async () => {
    const created = await phone.fetch(`${origin}/api/scenes`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${manager.bearer()?.token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        schemaVersion: 1,
        id: 'evening',
        name: 'Evening',
        members: [{ endpointId: 'ep_mqtt_desk_lamp', targetState: { on_off: true } }],
      }),
    });
    expect(created.status, await created.clone().text()).toBeLessThan(300);
    await home.home.refresh();
    const scene = () =>
      home.home
        .getSnapshot()
        .snapshot?.states.find(({ entity_id }) => entity_id.startsWith('scene.'));
    await vi.waitFor(() => expect(scene()).toBeDefined(), 5000);
    heard.length = 0;
    await home.home.controlDevice(scene()?.entity_id ?? '', 'run');
    await vi.waitFor(() => expect(light()?.state).toBe('on'), 5000);
    expect(heard).toEqual(['ON']);
    expect(home.home.commands.getSnapshot().at(-1)?.phase).toBe('accepted');
  });

  it('keeps the home on screen without a network, sends nothing, and catches up after', async () => {
    phone.loseNetwork();
    await vi.waitFor(() => expect(home.home.getSnapshot().offline).toBe(true), 5000);
    expect(light()?.state).toBe('on');
    heard.length = 0;
    await home.home.controlDevice(lightId(), 'toggle');
    await say('OFF');
    phone.reachable = true;
    await vi.waitFor(() => expect(home.home.getSnapshot().offline).toBe(false), 10_000);
    await vi.waitFor(() => expect(light()?.state).toBe('off'), 5000);
    expect(heard).toEqual([]);
  }, 30_000);

  it('opens from memory after a restart while the hub is away, then becomes live', async () => {
    home.setActive(false);
    home.close();
    phone.loseNetwork();
    manager = phone.manager();
    await manager.resume();
    home = phone.open(manager);
    await expect(home.open()).rejects.toThrow();
    expect(home.home.getSnapshot()).toMatchObject({ cached: true, offline: true });
    expect(light()?.state).toBe('off');
    home.setActive(true);
    phone.reachable = true;
    await vi.waitFor(() => expect(home.home.connected).toBe(true), 10_000);
    expect(home.home.getSnapshot().cached).toBe(false);
  }, 30_000);

  it('leaves nothing of the home on the phone after signing out', async () => {
    const { token } = manager.bearer() ?? { token: '' };
    await home.signOut();
    expect(phone.credentials).toBeNull();
    expect([...phone.stored.keys()]).toEqual([]);
    const after = await fetch(`${origin}/api/devices`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(after.status).toBe(401);
  });
});
