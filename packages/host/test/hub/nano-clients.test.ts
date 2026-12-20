/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { it, expect } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validateSessionCredentials, type ClientSessionCredentials } from '@haus/core/auth';
import { randomUUID } from 'node:crypto';
import { openEmbedded } from '../../src/hub/security/embedded.js';
import { openMobileHubHome } from '../../../../apps/mobile/src/home/hub-home.js';
import { MobileHubSessionManager } from '../../../../apps/mobile/src/auth/hub-session.js';
import { HubHomeFeed, type HubHomeData } from '../../../../apps/mobile/src/home/hub-feed.js';
import { KvSyncReplicaStore } from '@haus/core/sync';
import { parseDiscoveredHausHub } from '../../src/discovery.js';
import { HubConnection } from '../../src/hub/connection.js';
import {
  NanoProcess,
  ensureNanoTlsServerBinary,
  startMockLanDevices,
  openFileKv,
} from './nano-slice-harness.js';

function store(path: string) {
  let saved: ClientSessionCredentials | null = null;
  return {
    assertAvailable() {
      if (!path) throw new Error('no_store');
    },
    async loadHubSession() {
      return validateSessionCredentials(saved);
    },
    async saveHubSession(next: ClientSessionCredentials) {
      saved = next;
    },
    async clearHubSession() {
      saved = null;
    },
    syncKv: openFileKv(path),
  };
}

it('uses the shipping Hub connection and scoped secure session store for Nano', async () => {
  const bin = ensureNanoTlsServerBinary();
  const dir = await mkdtemp(join(tmpdir(), 'haus-clients-'));
  const lan = await startMockLanDevices();
  const { proc, boot } = await NanoProcess.spawn(bin, join(dir, 'flash'));
  const state = store(join(dir, 'client'));
  const hub = new HubConnection(state, () => {});
  const peer = new HubConnection(store(join(dir, 'peer')), () => {});
  const restored = new HubConnection(state, () => {});
  const url = 'https://127.0.0.1:' + boot.staPort + '/#nano-sha256=';
  const target = url + boot.tlsFingerprint;
  const api = async (
    path: string,
    data?: Record<string, unknown>,
    method = data ? 'POST' : 'GET',
  ) => {
    if (
      method !== 'GET' &&
      /^(?:rooms|scenes|automations|preferences)(?:\/[^/]+)?$|^devices\/\d+$/.test(path)
    ) {
      const heads = (await hub.management({ path: 'sync/heads' })) as { configRevision: string };
      path += '?ifConfig=' + heads.configRevision;
    }
    return hub.management({ path, data, method });
  };
  try {
    await expect(
      hub.provisionWifi(target, 'test-network', randomUUID(), boot.setupPop),
    ).rejects.toThrow('embedded_http_403');
    const discovered = parseDiscoveredHausHub({
      type: 'haus-hub',
      host: 'localhost',
      name: 'Test',
      port: boot.staPort,
      addresses: ['127.0.0.1'],
      txt: boot.mdnsTxt,
    });
    expect(discovered).toMatchObject({ requiresPin: true, url: new URL(url).origin });
    expect(discovered?.url).not.toContain('#');
    const ap = 'https://127.0.0.1:' + boot.apPort + '/#nano-sha256=' + boot.tlsFingerprint;
    expect(await hub.provisionWifi(ap, 'test-network', randomUUID(), boot.setupPop)).toMatchObject({
      provisioned: true,
      hubId: boot.hubId,
    });
    await expect(hub.connect(url + '0'.repeat(64))).rejects.toThrow('embedded_pin_mismatch');
    await expect(hub.connect(target)).rejects.toThrow('pairing_code_required');
    const session = await hub.connect(target, boot.setupPop);
    expect(session.kind).toBe('haus-hub');
    expect(session.embedded).toBe(true);
    expect(hub.getTerminalAccess()).toBeNull();
    expect(hub.getBearerToken()).toBeUndefined();
    await expect(hub.connect(url + '1'.repeat(64))).rejects.toThrow('embedded_pin_mismatch');
    expect(hub.capabilities.canUse('home.scenes')).toBe(true);
    expect(hub.capabilities.canUse('camera.live')).toBe(false);
    expect(hub.capabilities.canUse('radio.bluetooth')).toBe(false);
    await expect(api('cameras')).rejects.toThrow();
    expect(await api('status')).toBeTruthy();
    expect(await api('diagnostics')).toBeTruthy();
    expect(await api('rooms', { id: 'office', name: 'Office' })).toMatchObject({ saved: true });
    expect(
      await api('devices', {
        protocol: 'wled',
        host: '127.0.0.1',
        port: lan.port,
        stableId: 'lamp',
        name: 'Lamp',
      }),
    ).toMatchObject({ admitted: true });
    expect(await api('devices/1', { roomId: 'office' }, 'PATCH')).toMatchObject({ saved: true });
    expect(
      await api('scenes', {
        id: 1,
        name: 'Read',
        members: [{ endpointId: '1', targetState: { on_off: true, brightness: 129 } }],
      }),
    ).toMatchObject({ saved: true });
    expect(
      await api('automations', { id: 2, triggerEndpointId: 1, triggerTo: 0, sceneId: 1 }),
    ).toMatchObject({ saved: true });
    const states = await hub.request<{ entity_id: string }[]>({ type: 'get_states' });
    expect(states.map((s) => s.entity_id)).toContain('scene.read');
    const light = states.find((s) => s.entity_id.startsWith('light.'));
    expect(light).toBeDefined();
    await hub.request({
      type: 'call_service',
      domain: 'light',
      service: 'turn_on',
      target: { entity_id: light?.entity_id },
      service_data: { brightness: 110 },
    });
    expect(lan.state.wledBri).toBe(110);
    const ruleConfig = {
      id: '3',
      mode: 'single',
      enabled: true,
      triggers: [{ type: 'state', endpointId: '1', to: 'on' }],
      conditions: [],
      actions: [{ type: 'action', action: { kind: 'activate_scene', payload: { sceneId: '1' } } }],
    };
    await expect(
      api('automations', { ...ruleConfig, conditions: [{ type: 'time' }] }),
    ).rejects.toThrow('unsupported_automation');
    expect(await api('automations', ruleConfig)).toMatchObject({ saved: true });
    expect(await api('automations')).toMatchObject({
      automations: expect.arrayContaining([expect.objectContaining(ruleConfig)]),
    });
    await api('automations/3', undefined, 'DELETE');
    const external = { ...ruleConfig, id: 'haus_night-001', name: 'Night' };
    expect(await api('automations', external)).toMatchObject({ id: external.id, saved: true });
    expect(await api('automations')).toMatchObject({
      automations: expect.arrayContaining([expect.objectContaining(external)]),
    });
    await expect(api('automations', { ...ruleConfig, id: 'x'.repeat(45) })).rejects.toThrow(
      'invalid_automation_id',
    );
    await expect(api('automations', { ...ruleConfig, id: '1073741823' })).rejects.toThrow(
      'invalid_automation_id',
    );
    await expect(
      api('automations', { ...external, actions: [...external.actions, ...external.actions] }),
    ).rejects.toThrow('unsupported_automation');
    await api('automations/haus_night-001', undefined, 'DELETE');
    await expect(
      api('automations/haus_night-001', { triggerEndpointId: 1, sceneId: 1 }, 'PATCH'),
    ).rejects.toThrow('automation_not_found');
    await expect(api('rooms/missing', { name: 'Moved' }, 'PATCH')).rejects.toThrow(
      'room_not_found',
    );
    await hub.refresh(true);
    const base = await hub.request<{ hausConfigRevision: string }>({ type: 'get_config' });
    const created = await hub.request<{ area_id: string; _hausConfigRevision: string }>({
      type: 'config/area_registry/create',
      name: 'Temporary',
      baseRevision: base.hausConfigRevision,
    });
    expect(created.area_id).toBeTruthy();
    expect(created._hausConfigRevision).toMatch(/^\d+$/);
    await expect(
      hub.request({
        type: 'config/area_registry/delete',
        area_id: created.area_id,
        baseRevision: base.hausConfigRevision,
      }),
    ).rejects.toThrow('config_revision_conflict');
    await hub.request({
      type: 'config/area_registry/delete',
      area_id: created.area_id,
      baseRevision: created._hausConfigRevision,
    });
    const editor = 'config/automation/config/haus_test-01';
    const form = {
      alias: 'Read at night',
      mode: 'single',
      initial_state: true,
      triggers: [{ trigger: 'state', entity_id: light?.entity_id, to: 'on' }],
      conditions: [],
      actions: [{ action: 'scene.turn_on', target: { entity_id: 'scene.read' } }],
    };
    const baseRevision = (await hub.request<{ hausConfigRevision: string }>({ type: 'get_config' }))
      .hausConfigRevision;
    const create = { method: 'POST', path: editor, data: form, createOnly: true, baseRevision };
    for (const actions of [
      [{ ...form.actions[0], data: { transition: 3 } }],
      [{ ...form.actions[0], target: { entity_id: 'scene.read', area_id: 'office' } }],
      [{ ...form.actions[0], enabled: false }],
    ]) {
      await expect(hub.management({ ...create, data: { ...form, actions } })).rejects.toThrow(
        'unsupported_automation',
      );
    }
    await hub.management(create);
    const readRule = async () =>
      (await hub.management({ method: 'GET', path: editor })) as Record<string, unknown> & {
        _hausConfigRevision: string;
      };
    const { _hausConfigRevision, ...ruleDraft } = await readRule();
    expect(ruleDraft).toMatchObject(form);
    await expect(hub.management({ ...create, baseRevision: _hausConfigRevision })).rejects.toThrow(
      'config_revision_conflict',
    );
    await hub.management({
      method: 'POST',
      path: editor,
      data: { ...ruleDraft, alias: 'Updated' },
      baseRevision: _hausConfigRevision,
    });
    const changed = await readRule();
    expect(changed.alias).toBe('Updated');
    await expect(
      hub.management({ method: 'DELETE', path: editor, baseRevision: _hausConfigRevision }),
    ).rejects.toThrow('config_revision_conflict');
    await hub.management({
      method: 'DELETE',
      path: editor,
      baseRevision: changed._hausConfigRevision,
    });
    const config = 'config/scene/config/1';
    // A renderer's edit is bound to its displayed configuration, even after the
    // host has pulled newer data. Another writer must succeed and leave this draft stale.
    await hub.refresh(true);
    const draft = (await hub.management({ method: 'GET', path: config })) as {
      _hausConfigRevision: string;
    };
    const sceneData = {
      name: 'Read',
      entities: { [String(light?.entity_id)]: { state: 'on', brightness: 129 } },
    };
    await expect(hub.management({ method: 'POST', path: config, data: sceneData })).rejects.toThrow(
      'config_revision_required',
    );
    await hub.management({
      method: 'POST',
      path: config,
      data: sceneData,
      baseRevision: draft._hausConfigRevision,
    });
    await expect(
      hub.management({
        method: 'POST',
        path: config,
        data: sceneData,
        baseRevision: draft._hausConfigRevision,
      }),
    ).rejects.toThrow('config_revision_conflict');
    const sceneRun = await hub.request<{ executions: { executionId: number }[] }>({
      type: 'call_service',
      domain: 'scene',
      service: 'turn_on',
      target: { entity_id: 'scene.read' },
    });
    await expect
      .poll(async () => api('actions/scenes/' + sceneRun.executions[0].executionId))
      .toMatchObject({ pending: 0, succeeded: 1 });
    const run = (await api('scenes/1/activate', {})) as { executionId: number };
    await expect
      .poll(async () => api('actions/scenes/' + run.executionId))
      .toMatchObject({ pending: 0, succeeded: 1 });
    expect(lan.state.wledBri).toBe(129);
    await expect(peer.connect(target)).rejects.toThrow('pairing_code_required');
    const pending = (await api('auth/pairing-requests')) as { requests: { sessionId: string }[] };
    expect(await hub.request({ type: 'persistent_notification/get' })).toHaveLength(0);
    const approval = (await api('auth/pairing-requests/approve', {
      sessionId: pending.requests[0].sessionId,
      role: 'guest',
    })) as { challengeCode: string };
    await peer.connect(target, approval.challengeCode);
    await expect(
      peer.management({ path: 'devices/1/command', method: 'POST', data: { command: 'toggle' } }),
    ).rejects.toThrow('insufficient_role');
    expect(await peer.request({ type: 'get_services' })).toEqual({});
    await expect(api('preferences?ifConfig=0', { view: 'home' }, 'PATCH')).rejects.toThrow(
      'config_revision_conflict',
    );
    expect(await api('preferences', { view: 'home' }, 'PATCH')).toEqual({ view: 'home' });
    const prefs = (await peer.readPreferences()) as {
      revision: string;
      value: Record<string, unknown>;
    };
    expect(prefs.value).toEqual({ view: 'home' });
    expect(await hub.writePreferences(prefs.revision, { theme: 'dark' })).toMatchObject({
      value: { view: 'home', theme: 'dark' },
    });
    expect(await hub.writePreferences(prefs.revision, { theme: 'light' })).toMatchObject({
      conflict: true,
      value: { theme: 'dark' },
    });
    const { transport } = await openEmbedded(new URL(url).origin, boot.tlsFingerprint);
    const storage = store(join(dir, 'phone'));
    const phone = new MobileHubSessionManager({
      storage,
      pinned: (origin, pin) => {
        if (origin !== transport.origin || pin !== transport.pin) throw new Error('pin_mismatch');
        return { fetch: transport.fetch };
      },
    });
    await expect(phone.pairWithHub(target)).rejects.toThrow('pairing_code_required');
    const offer = (await api('auth/pairing-requests')) as { requests: { sessionId: string }[] };
    const allow = (await api('auth/pairing-requests/approve', {
      sessionId: offer.requests[0].sessionId,
      role: 'member',
    })) as { challengeCode: string };
    expect((await phone.pairWithHub(target, allow.challengeCode)).session.clientRole).toBe(
      'member',
    );
    const before = await storage.loadHubSession();
    if (!before) throw new Error('missing_session');
    await storage.saveHubSession({ ...before, expiresAt: Date.now() });
    expect(await phone.resume()).toMatchObject({ hubId: boot.hubId });
    expect((await storage.loadHubSession())?.sessionToken !== before.sessionToken).toBe(true);
    let latest: HubHomeData | undefined;
    let cached = false;
    const get = async (path: string) => {
      const response = await transport.fetch(transport.origin + path, {
        headers: { authorization: 'Bearer ' + phone.bearer()?.token },
      });
      if (!response.ok) throw new Error('HTTP ' + response.status);
      return response.json();
    };
    const feedOptions = {
      get,
      compact: true,
      store: new KvSyncReplicaStore(storage.syncKv),
      endpoint: () => undefined,
      pollIntervalMs: 0,
      onData: (data: HubHomeData, offline = false) => {
        latest = data;
        cached = offline;
      },
    };
    const feed = new HubHomeFeed(feedOptions);
    await feed.refresh();
    expect(latest?.rooms).toContainEqual(expect.objectContaining({ id: 'office' }));
    expect(latest?.scenes).toContainEqual(expect.objectContaining({ id: '1', name: 'Read' }));
    expect(latest?.devices).toHaveLength(1);
    expect(Object.keys(latest?.states ?? {})).toContain('1');
    const restarted = new HubHomeFeed(feedOptions);
    await restarted.hydrate();
    expect(cached).toBe(true);
    await api('rooms', { id: 'guest', name: 'Guest' });
    await restarted.refresh();
    expect(cached).toBe(false);
    expect(latest?.rooms).toHaveLength(2);
    const savedConfig = (await hub.readPreferences()) as { revision: string };
    await expect(hub.management({ method: 'DELETE', path: 'rooms/guest' })).rejects.toThrow(
      'config_revision_required',
    );
    await api('rooms/guest', undefined, 'DELETE');
    await expect(
      api('rooms?ifConfig=' + savedConfig.revision, { id: 'guest', name: 'Stale' }),
    ).rejects.toThrow('config_revision_conflict');
    await restarted.refresh();
    expect(latest?.rooms).toHaveLength(1);
    const runtime = await openMobileHubHome(phone, 'Home', {
      persistence: storage.syncKv,
      pollIntervalMs: 0,
      openLiveSocket: null,
    });
    try {
      expect(
        runtime.store.getState().snapshot?.states.some((row) => row.entity_id === 'scene.1'),
      ).toBe(true);
      const mr = (await runtime.requestHub?.('POST', '/api/scenes/1/activate', {})) as {
        executionId: number;
      };
      await expect
        .poll(async () => api('actions/scenes/' + mr.executionId))
        .toMatchObject({ pending: 0, succeeded: 1 });
      await expect(runtime.requestHub?.('GET', '/api/cameras')).rejects.toThrow(
        'unsupported_embedded_route',
      );
      await expect(phone.pairWithHub(transport.origin)).rejects.toThrow('embedded_pin_required');
    } finally {
      runtime.dispose();
    }
    await phone.logout();
    transport.close();
    hub.dispose();
    expect(await restored.getSession()).toMatchObject({ kind: 'haus-hub' });
    expect(await restored.request({ type: 'get_states' })).toContainEqual(
      expect.objectContaining({ entity_id: 'scene.read' }),
    );
    await peer.disconnect();
    restored.dispose();
    await proc.stop();
    const next = await NanoProcess.spawn(bin, join(dir, 'flash'));
    const moved = new HubConnection(state, () => {});
    try {
      expect(next.boot.provisioned).toBe(true);
      expect(next.boot.tlsFingerprint === boot.tlsFingerprint).toBe(true);
      const newUrl = 'https://127.0.0.1:' + next.boot.staPort;
      await moved.connect(newUrl + '/#nano-sha256=' + next.boot.tlsFingerprint);
      expect(moved.serverUrl).toBe(newUrl);
      expect(await moved.management({ path: 'scenes' })).toMatchObject({
        scenes: [{ id: '1', name: 'Read' }],
      });
      await moved.disconnect();
      expect(await state.loadHubSession()).toBeNull();
    } finally {
      moved.dispose();
      await next.proc.stop();
    }
  } finally {
    hub.dispose();
    peer.dispose();
    restored.dispose();
    await proc.stop();
    await lan.close();
    await rm(dir, { recursive: true, force: true });
  }
}, 120000);
