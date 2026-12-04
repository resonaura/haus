/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow } from 'electron';
import {
  clickById,
  createElectronTestState,
  registerIsolatedIpc,
  startIsolatedLoopbackHub,
  waitForId,
} from './check-media-electron-fixtures.mjs';

void run();

async function run() {
  const watchdog = setTimeout(() => {
    console.error('Electron media E2E check timed out.');
    app.exit(1);
  }, 40_000);

  const state = createElectronTestState();
  let hub;
  let win;
  const rendererErrors = [];
  try {
    await app.whenReady();
    hub = await startIsolatedLoopbackHub(state);
    registerIsolatedIpc(hub.url, () => win, state);

    win = new BrowserWindow({
      show: false,
      width: 1360,
      height: 900,
      webPreferences: {
        preload: fileURLToPath(new URL('../out/preload/index.mjs', import.meta.url)),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
      },
    });
    win.webContents.on('console-message', (ev) => {
      if ((ev?.level ?? 0) >= 3 && typeof ev?.message === 'string') {
        rendererErrors.push(ev.message);
      }
    });
    win.webContents.on('render-process-gone', (_ev, details) => {
      rendererErrors.push(`render-process-gone:${details.reason}`);
    });

    await win.loadFile(fileURLToPath(new URL('../out/renderer/index.html', import.meta.url)));
    await new Promise((r) => setTimeout(r, 900));

    // Open Media category via Sidebar button
    const openedMediaNav = await win.webContents.executeJavaScript(`(() => {
      const btns = [...document.querySelectorAll('button, [role="button"]')];
      const mediaBtn = btns.find((b) => /media|speakers|audio/i.test(b.textContent || ''));
      if (mediaBtn) { mediaBtn.click(); return mediaBtn.textContent?.trim() || 'clicked'; }
      return null;
    })()`);
    assert(openedMediaNav, 'Could not find Media/Audio navigation entry in Electron Sidebar');
    await new Promise((r) => setTimeout(r, 350));

    const studioBtn = await win.webContents.executeJavaScript(
      `Boolean(document.getElementById('open-electron-audio-studio'))`,
    );
    if (studioBtn) await clickById(win, 'open-electron-audio-studio');
    await waitForId(win, 'universal-media-workspace');

    // 1. Driver onboarding lifecycle inside live Electron BrowserWindow (explicitly simulated OS IPC)
    await clickById(win, 'install-haus-audio-driver');
    await waitForId(win, 'select-haus-audio-output');
    await clickById(win, 'select-haus-audio-output');
    await waitForId(win, 'media-picker');

    // 2. Select 1st destination -> add 2nd destination -> remove 2nd destination (real HTTP routes)
    const deviceIds = await win.webContents.executeJavaScript(`
      [...document.querySelectorAll('[id^="media-picker-device-"]')].map((b) => b.id)
    `);
    assert(deviceIds.length >= 2, `Expected >=2 destination rows, got: ${deviceIds.join(', ')}`);
    await clickById(win, deviceIds[0]);
    await new Promise((r) => setTimeout(r, 180));
    await clickById(win, deviceIds[1]);
    await new Promise((r) => setTimeout(r, 180));
    const twoDestRoute = state.hubRequests.find(
      (r) =>
        r.method === 'POST' &&
        r.path === '/api/media/routes' &&
        r.body?.destinationDeviceIds?.length === 2,
    );
    assert(twoDestRoute, 'Adding a second destination did not POST a 2-destination route');
    await clickById(win, deviceIds[1]);
    await new Promise((r) => setTimeout(r, 180));
    const singleAgainCount = state.hubRequests.filter(
      (r) =>
        r.method === 'POST' &&
        r.path === '/api/media/routes' &&
        r.body?.destinationDeviceIds?.length === 1,
    ).length;
    assert(
      singleAgainCount >= 2,
      'Removing second destination did not restore 1-destination route',
    );

    // 3. Now Playing + Live VU Meter telemetry (no fake waveform when silent!)
    await clickById(win, 'media-tab-now-playing');
    const cardSessionId = await win.webContents.executeJavaScript(`(() => {
      const card = document.querySelector('[id^="now-playing-card-"]');
      return card ? card.id.replace('now-playing-card-', '') : null;
    })()`);
    assert(cardSessionId, 'Now Playing session card not rendered for active Narnia Hi-Fi');
    const meterBefore = await win.webContents.executeJavaScript(
      `Boolean(document.getElementById(${JSON.stringify(`media-meter-${cardSessionId}`)}))`,
    );
    assert.equal(
      meterBefore,
      false,
      'VU meter must stay hidden when no live signal telemetry is active',
    );

    win.webContents.send('haus:event', {
      type: 'helper-live',
      scope: hub.url,
      online: true,
      topic: 'media-meters',
      stateChanges: {
        [cardSessionId]: {
          routeId: cardSessionId,
          timestampMs: Date.now(),
          active: true,
          channels: [
            { peak: 0.69, rms: 0.45 },
            { peak: 0.64, rms: 0.41 },
          ],
          peakDbfs: -3.2,
          rmsDbfs: -7.1,
        },
      },
    });
    await waitForId(win, `media-meter-${cardSessionId}`);
    const meterText = await win.webContents.executeJavaScript(
      `document.getElementById(${JSON.stringify(`media-meter-${cardSessionId}`)})?.innerText || ''`,
    );
    assert(
      meterText.includes('-3.2 dBFS'),
      `Expected live -3.2 dBFS meter reading, got: ${meterText}`,
    );

    const playableId = await win.webContents.executeJavaScript(`
      [...document.querySelectorAll('[id^="np-play-"]')].find((button) => !button.id.includes('hub-route:'))?.id
    `);
    assert(playableId, 'Missing play/pause control for the independent HA media session');
    await clickById(win, playableId);
    assert(
      state.serviceCalls.some(
        (c) => c.domain === 'media_player' && c.service === 'media_play_pause',
      ),
      'Now Playing Play/Pause did not dispatch call_service media_play_pause',
    );

    // 4. Multiroom & Surround Studio: Surround -> FL role -> assign speaker -> safe test tone -> Save Group
    await clickById(win, 'media-tab-groups');
    await clickById(win, 'group-mode-surround');
    await clickById(win, 'stage-role-FL');
    await waitForId(win, 'assign-speaker-FL');
    const assignedVal = await win.webContents.executeJavaScript(`(() => {
      const container = document.getElementById('assign-speaker-FL');
      const sel = container?.tagName === 'SELECT' ? container : container?.querySelector('select');
      if (!sel) return null;
      const opt = [...sel.options].find((o) => o.value);
      if (!opt) return null;
      const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set;
      setter?.call(sel, opt.value);
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      return opt.value;
    })()`);
    assert(assignedVal, 'Failed to assign speaker to Surround FL role in Electron');
    await waitForId(win, 'test-tone-FL');
    await clickById(win, 'test-tone-FL');
    await new Promise((r) => setTimeout(r, 150));
    assert(
      state.hubRequests.some((r) => r.method === 'POST' && r.path === '/api/media/test-tone'),
      'Clicking Play safe test tone did not POST /api/media/test-tone',
    );
    await clickById(win, 'group-studio-save');
    await new Promise((r) => setTimeout(r, 200));
    const savedGroupIds = Object.keys(state.savedPreferences.mediaGroups ?? {});
    assert(
      savedGroupIds.length >= 1,
      'Saving surround group did not persist mediaGroups in preferences',
    );

    // 5. Switch to saved group in Speakers & TV picker -> triggers group route
    await clickById(win, 'media-tab-destinations');
    const groupBtnId = `media-picker-group-${savedGroupIds[0]}`;
    await waitForId(win, groupBtnId);
    const routeCountBeforeGroup = state.hubRequests.filter(
      (r) => r.method === 'POST' && r.path === '/api/media/routes',
    ).length;
    await clickById(win, groupBtnId);
    await new Promise((r) => setTimeout(r, 200));
    const routeCountAfterGroup = state.hubRequests.filter(
      (r) => r.method === 'POST' && r.path === '/api/media/routes',
    ).length;
    assert(
      routeCountAfterGroup > routeCountBeforeGroup,
      'Selecting saved group did not issue route request',
    );

    // 6. Hub Receivers settings -> Rename receiver & Save -> verifies updated friendlyName sent to Hub
    await clickById(win, 'media-tab-receivers');
    await waitForId(win, 'receiver-friendly-name');
    await win.webContents.executeJavaScript(`(() => {
      const wrap = document.getElementById('receiver-friendly-name');
      const input = wrap?.tagName === 'INPUT' ? wrap : wrap?.querySelector('input');
      if (!input) throw new Error('receiver-friendly-name input not found');
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      setter?.call(input, 'Narnia Studio Hub');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await new Promise((r) => setTimeout(r, 120));
    await clickById(win, 'receiver-save');
    await new Promise((r) => setTimeout(r, 200));
    const receiverPost = state.hubRequests.find(
      (r) => r.method === 'POST' && r.path === '/api/media/receiver',
    );
    assert(receiverPost, 'Saving Hub receiver config did not POST /api/media/receiver');
    assert.equal(receiverPost.body?.friendlyName, 'Narnia Studio Hub');

    // 7. Intercom workspace -> select announce mode & endpoint -> Start -> End
    await clickById(win, 'media-tab-intercom');
    await clickById(win, 'intercom-mode-announce');
    await win.webContents.executeJavaScript(`(() => {
      const ep = document.querySelector('[id^="intercom-ep-"]');
      if (ep) ep.click();
    })()`);
    await new Promise((r) => setTimeout(r, 120));
    await clickById(win, 'intercom-start');
    await new Promise((r) => setTimeout(r, 200));
    assert(
      state.hubRequests.some((r) => r.method === 'POST' && r.path === '/api/media/intercom/calls'),
      'Starting Intercom did not POST /api/media/intercom/calls',
    );
    await clickById(win, 'intercom-end-call');
    await new Promise((r) => setTimeout(r, 200));
    assert(
      state.hubRequests.some(
        (r) =>
          r.method === 'POST' &&
          r.path.includes('/api/media/intercom/calls/') &&
          r.path.endsWith('/stop'),
      ),
      'Ending Intercom did not POST stop endpoint',
    );

    // 8. Error recovery + Restore previous OS output
    state.failNextRouteStart = true;
    await clickById(win, 'media-tab-destinations');
    await clickById(win, 'media-picker-everywhere');
    await new Promise((r) => setTimeout(r, 300));
    const errorState = await win.webContents.executeJavaScript(`(() => {
      const alert = document.querySelector('[role="alert"]');
      const checkedDevices = [...document.querySelectorAll('[id^="media-picker-device-"][aria-checked="true"]')];
      return { alertText: alert?.textContent || '', checkedCount: checkedDevices.length };
    })()`);
    assert(
      errorState.alertText.includes('Playback route interrupted'),
      `Missing route error alert: ${JSON.stringify(errorState)}`,
    );
    assert.equal(
      errorState.checkedCount,
      0,
      'Failed route execution must clear destination selection',
    );
    await clickById(win, 'media-picker-restore-os');
    await new Promise((r) => setTimeout(r, 150));
    assert(
      state.osRestoreInvokedCount >= 1,
      'Restore system speaker button did not invoke restore IPC',
    );
    assert.equal(
      rendererErrors.length,
      0,
      `Uncaught renderer errors: ${rendererErrors.join(' | ')}`,
    );

    console.log(
      JSON.stringify({
        ok: true,
        electronVersion: process.versions.electron,
        simulatedOsIpcOnly: true,
        realLoopbackHubHttp: true,
        hubRequestsObserved: state.hubRequests.map((r) => `${r.method} ${r.path}`),
        serviceCallsObserved: state.serviceCalls.length,
        savedGroupsCount: savedGroupIds.length,
        renamedReceiver: receiverPost.body?.friendlyName,
        osRestoreInvokedCount: state.osRestoreInvokedCount,
      }),
    );
  } catch (err) {
    console.error('Electron media E2E failed:', err);
    process.exitCode = 1;
  } finally {
    win?.destroy();
    if (hub?.server) await new Promise((r) => hub.server.close(() => r()));
    clearTimeout(watchdog);
    app.exit(Number(process.exitCode ?? 0));
  }
}
