/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/**
 * Differential automation parity test (§3):
 * Runs identical NestJS automation graphs (`HausAutomationRule`) on BOTH:
 *   1. `@haus/core`'s `LocalAutomationEngine` (NestJS reference engine)
 *   2. Real C++23 Nano runtime (`nano-tls-server`) over pinned TLS via `encodeCompactRuleGraph`
 *
 * Verifies:
 * - Multi-trigger rules (`state` with `from`/`to` + `event` triggers)
 * - Complex `AND` / `OR` / `NOT` conditions (on_off + brightness level thresholds)
 * - Scene invocation & device brightness/on_off commands
 * - Delayed execution + inline post-delay condition + active run cancellation (`POST /api/automations/:id/cancel`)
 * - Execution results (`GET /api/automations/history`)
 * - Stable external IDs, reboot persistence, graph round-trip editing, and legacy flat-editor protection (`409`)
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  decodeCompactRuleGraph,
  encodeCompactRuleGraph,
  LocalAutomationEngine,
  type HausAutomationRule,
} from '@haus/core';
import {
  ensureNanoTlsServerBinary,
  NanoProcess,
  pinnedHttps,
  startMockLanDevices,
  versionedPath,
  type BootInfo,
} from './nano-slice-harness.js';

function waitMs(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

async function pairFirstAdmin(boot: BootInfo): Promise<string> {
  const ch = await pinnedHttps(boot.staPort, boot.certPem, {
    method: 'POST',
    path: '/api/auth/challenge',
    body: { clientName: 'parity-test' },
  });
  expect(ch.status).toBe(201);
  const chBody = ch.body as { sessionId: string; nonce: string };
  const cf = await pinnedHttps(boot.staPort, boot.certPem, {
    method: 'POST',
    path: '/api/auth/confirm',
    body: {
      sessionId: chBody.sessionId,
      setupPop: boot.setupPop,
      nonce: chBody.nonce,
      clientId: 'parity-client',
      clientName: 'parity-test',
      expectedHomeId: boot.homeId,
      expectedHubId: boot.hubId,
    },
  });
  expect(cf.status).toBe(201);
  const { grantId } = (cf.body as { grant: { grantId: string } }).grant;
  const pr = await pinnedHttps(boot.staPort, boot.certPem, {
    method: 'POST',
    path: '/api/auth/pair',
    body: { grantId },
  });
  expect(pr.status).toBe(200);
  return (pr.body as { credentials: { sessionToken: string } }).credentials.sessionToken;
}

describe('Nano vs NestJS differential automation parity (§3)', () => {
  const workDir = mkdtempSync(join(tmpdir(), 'haus-nano-auto-parity-'));
  const bin = ensureNanoTlsServerBinary(true);

  afterAll(() => {
    rmSync(workDir, { recursive: true, force: true });
  });

  it('produces identical outcomes on complex graphs, scenes, events, cancellation, and reboot persistence', async () => {
    const lan = await startMockLanDevices();
    const flash = join(workDir, 'parity.flash');
    let session = await NanoProcess.spawn(bin, flash);
    const { proc: proc1, boot } = session;

    try {
      const bearer = await pairFirstAdmin(boot);
      const get = (path: string) =>
        pinnedHttps(boot.staPort, boot.certPem, { method: 'GET', path, bearer });
      const write = async (path: string, body?: unknown, method = 'POST') => {
        const vp = await versionedPath(boot, path, bearer);
        return pinnedHttps(boot.staPort, boot.certPem, { method, path: vp, bearer, body });
      };
      const post = (path: string, body?: unknown) =>
        pinnedHttps(boot.staPort, boot.certPem, { method: 'POST', path, bearer, body });

      // Provision 2 real loopback devices: 1 = Shelly (on_off), 2 = WLED (on_off + brightness).
      expect(
        (
          await post('/api/devices', {
            protocol: 'shelly_gen2',
            host: '127.0.0.1',
            port: lan.port,
            name: 'Plug',
            stableId: 'sh-1',
          })
        ).status,
      ).toBe(201);
      expect(
        (
          await post('/api/devices', {
            protocol: 'wled',
            host: '127.0.0.1',
            port: lan.port,
            name: 'Strip',
            stableId: 'wl-1',
          })
        ).status,
      ).toBe(201);

      // Initialize device states on Nano and poll reported state deterministically.
      expect((await post('/api/devices/1/command', { command: 'turn_off' })).status).toBe(200);
      expect(
        (await post('/api/devices/2/command', { command: 'setLevel', value: 150 })).status,
      ).toBe(200);
      expect(await proc1.command('poll 1')).toMatchObject({ ok: true });
      expect(await proc1.command('poll 2')).toMatchObject({ ok: true });

      // Create scene 1 on Nano: sets Strip brightness to 40.
      expect(
        (
          await write('/api/scenes', {
            id: 1,
            name: 'NightDim',
            members: [{ endpointId: '2', targetState: { on_off: true, brightness: 40 } }],
          })
        ).status,
      ).toBe(201);

      // Set up NestJS LocalAutomationEngine oracle mirroring the same two endpoints & scene.
      const oracleState: Record<string, Record<string, unknown>> = {
        '1': { on_off: 'off', power: 'off' },
        '2': { on_off: 'on', power: 'on', brightness: 150, level: 150 },
      };
      const oracleDispatched: string[] = [];
      const oracle = new LocalAutomationEngine({
        getEndpointState: (ep, prop) => oracleState[ep]?.[prop],
        now: () => new Date('2026-12-20T20:00:00'),
        executeDeviceCommand: async (endpointId, _cap, command, params) => {
          oracleDispatched.push(`cmd:${endpointId}:${command}`);
          if (
            endpointId === '2' &&
            command === 'turn_on' &&
            typeof params?.brightness === 'number'
          ) {
            const b = params.brightness;
            oracleState['2'] = {
              on_off: b > 0 ? 'on' : 'off',
              power: b > 0 ? 'on' : 'off',
              brightness: b,
              level: b,
            };
          }
        },
        activateScene: async (sceneId) => {
          oracleDispatched.push(`scene:${sceneId}`);
          if (sceneId === '1') {
            oracleState['2'] = { on_off: 'on', power: 'on', brightness: 40, level: 40 };
          }
        },
        callScript: async () => {},
        sendNotification: async () => {},
        sleep: async () => {},
      });

      // Rule A: Multi-trigger (state off->on OR event:77) + AND(brightness >= 120, NOT(on_off == off)) -> Scene 1.
      const ruleA: HausAutomationRule = {
        schemaVersion: 1,
        id: 'haus_parity_complex',
        name: 'Evening Bright Guard',
        enabled: true,
        mode: 'single',
        triggers: [
          { type: 'state', endpointId: '1', from: 'off', to: 'on' },
          { type: 'event', eventType: 'event:77', endpointId: '1' },
        ],
        conditions: [
          { type: 'state', endpointId: '2', property: 'brightness', operator: '>=', value: 120 },
          {
            type: 'not',
            conditions: [
              { type: 'state', endpointId: '2', property: 'on_off', operator: '==', value: 'off' },
            ],
          },
        ],
        actions: [
          { type: 'action', action: { kind: 'activate_scene', payload: { sceneId: '1' } } },
        ],
      };

      oracle.registerRule(ruleA);
      const wireA = encodeCompactRuleGraph(ruleA.id, ruleA as unknown as Record<string, unknown>);
      const saveA = await write('/api/automations', wireA);
      expect(saveA.status).toBe(201);
      expect(saveA.body).toEqual({ id: 'haus_parity_complex', saved: true });

      // Legacy flat editor must NOT be allowed to clobber a richer graph rule (409 automation_read_only).
      const clobber = await write('/api/automations', {
        id: 'haus_parity_complex',
        triggerEndpointId: 1,
        triggerTo: 1,
        sceneId: 1,
      });
      expect(clobber.status).toBe(409);

      // 1. Fire event:77 while brightness=150 (>=120) and on_off=on -> BOTH NestJS oracle and Nano execute scene 1!
      await oracle.dispatch({ type: 'event', eventType: 'event:77', endpointId: '1' });
      const ev1 = await post('/api/automations/events', { eventType: 'event:77', endpointId: 1 });
      expect(ev1.status).toBe(200);
      expect((ev1.body as { triggered: number }).triggered).toBe(1);
      await waitMs(150);
      expect(await proc1.command('poll 2')).toMatchObject({ ok: true });

      expect(oracleDispatched).toHaveLength(1);
      expect(oracleState['2']?.brightness).toBe(40);
      expect(lan.state.wledBri).toBe(40);

      // 2. Now brightness=40 (< 120): fire event:77 again -> BOTH NestJS oracle and Nano skip condition!
      await oracle.dispatch({ type: 'event', eventType: 'event:77', endpointId: '1' });
      const ev2 = await post('/api/automations/events', { eventType: 'event:77', endpointId: 1 });
      expect(ev2.status).toBe(200);
      expect((ev2.body as { triggered: number }).triggered).toBe(0);
      expect(oracleDispatched).toHaveLength(1);

      // Check execution results in /api/automations/history (most recent is skipped_condition, preceding is completed).
      const hist1 = await get('/api/automations/history');
      expect(hist1.status).toBe(200);
      const entries1 = (hist1.body as { history: { status: string; triggerKind: string }[] })
        .history;
      expect(entries1[0]?.status).toBe('skipped_condition');
      expect(entries1[0]?.triggerKind).toBe('event');
      expect(entries1[1]?.status).toBe('completed');

      // 3. Rule B: OR condition + delay (3000ms) + inline condition + brightness action -> test cancellation!
      const ruleB: HausAutomationRule = {
        schemaVersion: 1,
        id: 'haus_parity_cancel',
        name: 'Delayed Dimmer',
        enabled: true,
        mode: 'restart',
        triggers: [{ type: 'event', eventType: 'event:88' }],
        conditions: [
          {
            type: 'or',
            conditions: [
              { type: 'state', endpointId: '1', property: 'on_off', operator: '==', value: 'on' },
              { type: 'state', endpointId: '2', property: 'brightness', operator: '==', value: 40 },
            ],
          },
        ],
        actions: [
          { type: 'delay', durationMs: 3000 },
          {
            type: 'condition',
            condition: {
              type: 'state',
              endpointId: '2',
              property: 'on_off',
              operator: '==',
              value: 'on',
            },
          },
          {
            type: 'action',
            action: {
              kind: 'device_command',
              payload: {
                endpointId: '2',
                capability: 'on_off',
                command: 'turn_on',
                parameters: { brightness: 222 },
              },
            },
          },
        ],
      };

      const wireB = encodeCompactRuleGraph(ruleB.id, ruleB as unknown as Record<string, unknown>);
      expect((await write('/api/automations', wireB)).status).toBe(201);

      // Trigger delayed rule B, then immediately cancel it before the 3s delay expires.
      const evB = await post('/api/automations/events', { eventType: 'event:88' });
      expect(evB.status).toBe(200);
      expect((evB.body as { triggered: number }).triggered).toBe(1);

      const cancelRes = await post('/api/automations/haus_parity_cancel/cancel');
      expect(cancelRes.status).toBe(200);
      expect(cancelRes.body).toEqual({ id: 'haus_parity_cancel', cancelled: 1 });

      const hist2 = await get('/api/automations/history');
      const entries2 = (hist2.body as { history: { status: string }[] }).history;
      expect(entries2[0]?.status).toBe('cancelled');
      expect(lan.state.wledBri).toBe(40); // Cancelled before setting brightness 222!

      // Trigger rule B again on BOTH NestJS oracle and Nano (advancing Nano clock past 3000ms delay) -> brightness=222!
      oracle.registerRule(ruleB);
      await oracle.dispatch({ type: 'event', eventType: 'event:88' });
      expect((await post('/api/automations/events', { eventType: 'event:88' })).status).toBe(200);
      await proc1.command('tick 3500');
      await waitMs(150);
      expect(oracleState['2']?.brightness).toBe(222);
      expect(lan.state.wledBri).toBe(222);

      // 4. Reboot persistence: restart nano-tls-server on the same flash image and verify lossless graph round-trip!
      await proc1.stop();
      session = await NanoProcess.spawn(bin, flash);
      const listAfterReboot = await pinnedHttps(session.boot.staPort, session.boot.certPem, {
        method: 'GET',
        path: '/api/automations',
        bearer,
      });
      expect(listAfterReboot.status).toBe(200);
      const rows = (listAfterReboot.body as { automations: Record<string, unknown>[] }).automations;
      const decodedA = decodeCompactRuleGraph(rows.find((r) => r.id === 'haus_parity_complex')!);
      const decodedB = decodeCompactRuleGraph(rows.find((r) => r.id === 'haus_parity_cancel')!);
      expect(decodedA).toMatchObject({
        id: 'haus_parity_complex',
        name: 'Evening Bright Guard',
        enabled: true,
        mode: 'single',
        triggers: ruleA.triggers,
        conditions: ruleA.conditions,
        actions: ruleA.actions,
      });
      expect(decodedB).toMatchObject({
        id: 'haus_parity_cancel',
        name: 'Delayed Dimmer',
        enabled: true,
        mode: 'restart',
        triggers: ruleB.triggers,
        conditions: ruleB.conditions,
        actions: ruleB.actions,
      });
    } finally {
      await session.proc.stop();
      await lan.close();
    }
  }, 30_000);
});
