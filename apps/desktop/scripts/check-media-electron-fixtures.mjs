/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { createServer } from 'node:http';
import { ipcMain } from 'electron';

export const SYNTHETIC_SNAPSHOT = {
  states: [
    {
      entity_id: 'media_player.narnia_hifi',
      state: 'playing',
      attributes: {
        friendly_name: 'Narnia Hi-Fi',
        media_title: 'Moonlight Sonata',
        media_artist: 'Beethoven',
        media_duration: 320,
        media_position: 42,
        media_position_updated_at: new Date().toISOString(),
        volume_level: 0.55,
        is_volume_muted: false,
        supported_features: 0x3ffff,
      },
      last_changed: new Date().toISOString(),
      last_updated: new Date().toISOString(),
    },
    {
      entity_id: 'media_player.narnia_sub',
      state: 'idle',
      attributes: {
        friendly_name: 'Narnia Subwoofer',
        volume_level: 0.4,
        supported_features: 0x3ffff,
      },
      last_changed: new Date().toISOString(),
      last_updated: new Date().toISOString(),
    },
    {
      entity_id: 'camera.narnia_door',
      state: 'idle',
      attributes: { friendly_name: 'Narnia Test Door', supported_features: 3 },
      last_changed: new Date().toISOString(),
      last_updated: new Date().toISOString(),
    },
  ],
  areas: [{ area_id: 'narnia_lab', name: 'Narnia Lab' }],
  devices: [
    { id: 'dev-narnia-hifi', name: 'Narnia Hi-Fi', area_id: 'narnia_lab', manufacturer: 'Haus' },
    { id: 'dev-narnia-sub', name: 'Narnia Subwoofer', area_id: 'narnia_lab', manufacturer: 'Haus' },
    { id: 'dev-narnia-cam', name: 'Narnia Test Door', area_id: 'narnia_lab', manufacturer: 'Haus' },
  ],
  entities: [
    { entity_id: 'media_player.narnia_hifi', device_id: 'dev-narnia-hifi', area_id: 'narnia_lab' },
    { entity_id: 'media_player.narnia_sub', device_id: 'dev-narnia-sub', area_id: 'narnia_lab' },
    { entity_id: 'camera.narnia_door', device_id: 'dev-narnia-cam', area_id: 'narnia_lab' },
  ],
  services: {},
  config: { location_name: 'Isolated Narnia Lab', unit_system: { temperature: '°C' } },
  user: { id: 'u-admin', name: 'Lab Admin', is_admin: true, is_owner: true },
};

export function createElectronTestState() {
  return {
    hubRequests: [],
    serviceCalls: [],
    failNextRouteStart: false,
    savedPreferences: { theme: 'dark' },
    osRestoreInvokedCount: 0,
    /** Explicitly simulated OS driver IPC (NOT live coreaudiod installation). */
    driverStatus: {
      platform: 'darwin',
      state: 'bundled-uninstalled',
      coreAudioPresent: false,
      isDefaultOutput: false,
      defaultOutputUid: 'BuiltInSpeakerDevice',
    },
  };
}

export function startIsolatedLoopbackHub(state) {
  return new Promise((resolveSrv) => {
    const server = createServer((req, res) => {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const rawBody = Buffer.concat(chunks).toString('utf8');
        let body;
        try {
          body = rawBody ? JSON.parse(rawBody) : undefined;
        } catch {
          body = rawBody;
        }
        const url = req.url || '/';
        state.hubRequests.push({ method: req.method, path: url, body });

        if (req.method === 'POST' && url === '/api/media/routes') {
          if (state.failNextRouteStart) {
            state.failNextRouteStart = false;
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ message: 'Simulated sink connect failure' }));
            return;
          }
          res.writeHead(201, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ routeId: 'route-electron-1', executionStatus: 'playing' }));
          return;
        }
        if (req.method === 'POST' && url === '/api/media/test-tone') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ executed: true, peakDbfs: -24, sampleCount: 2400 }));
          return;
        }
        if (req.method === 'POST' && url === '/api/media/receiver') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ running: true, friendlyName: body?.friendlyName ?? 'Lab Hub' }));
          return;
        }
        if (req.method === 'POST' && url === '/api/media/intercom/calls') {
          res.writeHead(201, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({ callId: 'ic-electron-1', state: 'speaking', playbackDucked: true }),
          );
          return;
        }
        if (
          req.method === 'POST' &&
          url.includes('/api/media/intercom/calls/') &&
          url.endsWith('/stop')
        ) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ stopped: true }));
          return;
        }
        if (req.method === 'GET' && url === '/api/preferences') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ value: state.savedPreferences }));
          return;
        }
        if (req.method === 'PATCH' && url === '/api/preferences') {
          state.savedPreferences = { ...state.savedPreferences, ...body };
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ value: state.savedPreferences }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
      });
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolveSrv({ server, url: `http://127.0.0.1:${addr.port}` });
    });
  });
}

export function registerIsolatedIpc(hubUrl, getWin, state) {
  const handle = (ch, fn) => ipcMain.handle(ch, fn);
  handle('haus:cached-home', () => ({ capturedAt: Date.now(), snapshot: SYNTHETIC_SNAPSHOT }));
  handle('haus:session', () => ({
    url: hubUrl,
    name: 'Isolated Narnia Lab Hub',
    kind: 'haus-hub',
  }));
  handle('haus:preferences', () => state.savedPreferences);
  handle('haus:set-preferences', (_ev, patch) => {
    state.savedPreferences = { ...state.savedPreferences, ...patch };
    return state.savedPreferences;
  });
  handle('haus:window-chrome', () => ({
    platform: process.platform,
    controls: 'native-left',
    maximized: false,
    fullscreen: false,
    focused: true,
  }));
  handle('haus:sidebar-material', () => 'none');
  handle('haus:renderer-ready', () => {
    getWin()?.webContents.send('haus:event', { type: 'connection', status: 'connected' });
    return undefined;
  });
  handle('haus:recovery', () => null);
  handle('haus:haptic-settings', () => ({ available: false, enabled: false, strength: 'medium' }));
  handle('haus:touchbar-update', () => undefined);
  handle('haus:discover', () => []);
  handle('haus:nvr-discover', () => []);
  handle('haus:server-ssh-servers', () => []);
  handle('haus:brand-icon', () => null);
  handle('haus:brand-icon-tile', () => null);
  handle('haus:camera-last-snapshot', () => null);
  handle('haus:camera-snapshot', () => null);
  handle('haus:camera-warm', () => null);
  handle('haus:subscribe', () => 'sub-isolated-1');
  handle('haus:unsubscribe', () => undefined);
  handle('haus:request', (_ev, msg) => {
    if (msg?.type === 'get_states') return SYNTHETIC_SNAPSHOT.states;
    if (msg?.type === 'get_config') return SYNTHETIC_SNAPSHOT.config;
    if (msg?.type === 'get_services') return SYNTHETIC_SNAPSHOT.services;
    if (msg?.type === 'auth/current_user') return SYNTHETIC_SNAPSHOT.user;
    if (msg?.type === 'config/area_registry/list') return SYNTHETIC_SNAPSHOT.areas;
    if (msg?.type === 'config/device_registry/list') return SYNTHETIC_SNAPSHOT.devices;
    if (msg?.type === 'config/entity_registry/list') return SYNTHETIC_SNAPSHOT.entities;
    if (msg?.type === 'call_service') {
      state.serviceCalls.push(msg);
      return { context: { id: `ctx-${state.serviceCalls.length}` } };
    }
    return [];
  });

  const proxyHub = async (_ev, req) => {
    const method = req?.method ?? 'GET';
    const path = req?.path?.startsWith('/api/') ? req.path : `/api${req?.path ?? ''}`;
    const resp = await fetch(`${hubUrl}${path}`, {
      method,
      headers: req?.data ? { 'Content-Type': 'application/json' } : undefined,
      body: req?.data ? JSON.stringify(req.data) : undefined,
    });
    const json = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      return { __hausIpcError: true, message: json.message || `HTTP ${resp.status}` };
    }
    return json;
  };
  handle('haus:helper', proxyHub);
  handle('haus:management', proxyHub);

  // Explicitly simulated OS driver IPC (host CoreAudio is untouched)
  handle('haus:system-audio-status', () => state.driverStatus);
  handle('haus:system-audio-active-route', () => undefined);
  handle('haus:system-audio-install', (_ev, confirmed) => {
    if (!confirmed) return { __hausIpcError: true, message: 'confirmation required' };
    state.driverStatus = { ...state.driverStatus, state: 'installed-idle', coreAudioPresent: true };
    return state.driverStatus;
  });
  handle('haus:system-audio-select-default', () => {
    state.driverStatus = {
      ...state.driverStatus,
      state: 'installed-active',
      isDefaultOutput: true,
    };
    getWin()?.webContents.send('haus:event', {
      type: 'system-audio-default-changed',
      status: state.driverStatus,
    });
    return state.driverStatus;
  });
  handle('haus:system-audio-restore-default', () => {
    state.osRestoreInvokedCount += 1;
    state.driverStatus = { ...state.driverStatus, state: 'installed-idle', isDefaultOutput: false };
    return true;
  });
}

export async function waitForId(win, id, timeoutMs = 8000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const found = await win.webContents.executeJavaScript(
      `Boolean(document.getElementById(${JSON.stringify(id)}))`,
    );
    if (found) return;
    await new Promise((r) => setTimeout(r, 80));
  }
  const dump = await win.webContents.executeJavaScript(`document.body.innerText.slice(0, 600)`);
  throw new Error(`Timed out waiting for element #${id}. Body text:\n${dump}`);
}

export async function clickById(win, id) {
  await waitForId(win, id);
  await win.webContents.executeJavaScript(`
    (() => {
      const el = document.getElementById(${JSON.stringify(id)});
      if (!el) throw new Error('Element not found: ' + ${JSON.stringify(id)});
      el.click();
    })()
  `);
  await new Promise((r) => setTimeout(r, 140));
}
