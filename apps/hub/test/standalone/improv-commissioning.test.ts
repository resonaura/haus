/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import {
  IMPROV_CHARACTERISTICS,
  ImprovState,
  improvChecksum,
  type Advertisement,
  type CommissioningEvent,
  type RadioAgent,
  type RadioConnection,
} from '@haus/core';
import { createNestApp } from '../../src/nest.js';
import { HUB_AUTH_SERVICE } from '../../src/auth/tokens.js';
import type { HubAuthService } from '../../src/auth/service.js';
import { CommissioningService } from '../../src/commissioning/service.js';

let tempDirs: string[] = [];

afterEach(async () => {
  for (const dir of tempDirs) {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
  tempDirs = [];
});

async function createTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'haus-improv-test-'));
  tempDirs.push(dir);
  return dir;
}

function createMockBleDevice(options: {
  identifier: string;
  name: string;
  redirectUrl: string;
}): RadioAgent {
  const adv: Advertisement = {
    agentId: 'agent-hub-ble',
    transport: 'ble',
    protocol: 'improv',
    identifier: options.identifier,
    name: options.name,
  };

  return {
    id: 'agent-hub-ble',
    platform: 'hub',
    async *scan() {
      yield adv;
    },
    async connect(): Promise<RadioConnection> {
      let stateCb: ((d: Uint8Array) => void) | undefined;
      let rpcCb: ((d: Uint8Array) => void) | undefined;

      return {
        device: { agentId: 'agent-hub-ble', identifier: options.identifier, transport: 'ble' },
        async readCharacteristic(_s, c) {
          if (c === IMPROV_CHARACTERISTICS.currentState) {
            return new Uint8Array([ImprovState.authorized]);
          }
          return new Uint8Array();
        },
        async writeCharacteristic(_s, c) {
          if (c === IMPROV_CHARACTERISTICS.rpcCommand) {
            const urlBytes = new TextEncoder().encode(options.redirectUrl);
            const body = new Uint8Array([1, urlBytes.length + 1, urlBytes.length, ...urlBytes]);
            rpcCb?.(new Uint8Array([...body, improvChecksum(body)]));
            stateCb?.(new Uint8Array([ImprovState.provisioned]));
          }
        },
        async subscribeCharacteristic(_s, c, l) {
          if (c === IMPROV_CHARACTERISTICS.currentState) {
            stateCb = l;
          } else if (c === IMPROV_CHARACTERISTICS.rpcResult) {
            rpcCb = l;
          }
          return () => undefined;
        },
        async close() {},
      };
    },
  };
}

describe('Improv Commissioning Standalone Suite', () => {
  it('executes full Improv onboarding lifecycle via Hub Nest REST API', async () => {
    const dir = await createTempDir();
    const app = await createNestApp({ dataDirectory: dir, port: 0 });
    await app.listen(0);

    const port = (app.getHttpServer().address() as AddressInfo).port;
    const base = `http://127.0.0.1:${port}`;
    const authService = app.get<HubAuthService>(HUB_AUTH_SERVICE);
    const commService = app.get<CommissioningService>(CommissioningService);

    const agent = createMockBleDevice({
      identifier: 'EE:55:66:77:88:99',
      name: 'ESPHome-Dimmer',
      redirectUrl: 'http://192.168.4.200/',
    });
    commService.radios.register(agent);

    try {
      const challengeRes = await fetch(`${base}/api/auth/challenge`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({}),
      });
      const challenge = (await challengeRes.json()) as { sessionId: string };
      const challengeCode = authService.pairing.getSession(challenge.sessionId)!.challengeCode;

      const confirmRes = await fetch(`${base}/api/auth/confirm`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          sessionId: challenge.sessionId,
          challengeCode,
          client: { clientId: 'admin-client', clientName: 'Admin Phone', role: 'admin' },
        }),
      });
      const confirmed = (await confirmRes.json()) as { grant: { homeId: string } };

      const pairRes = await fetch(`${base}/api/auth/pair`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ grant: confirmed.grant }),
      });
      const paired = (await pairRes.json()) as { credentials: { sessionToken: string } };
      const token = paired.credentials.sessionToken;
      const headers = {
        authorization: `Bearer ${token}`,
        'x-haus-home-id': confirmed.grant.homeId,
        'content-type': 'application/json',
      };

      // 1. Initiate commissioning session with Improv code
      const sessionRes = await fetch(`${base}/api/commissioning/sessions`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ code: 'improv:ESPHome-Dimmer' }),
      });
      expect(sessionRes.status).toBe(202);
      const session = (await sessionRes.json()) as {
        commissioningId: string;
        state: string;
        parsedCode: { protocol: string };
      };
      expect(session.parsedCode.protocol).toBe('improv');

      // 2. Poll session - transitions to OBTAIN_NETWORK_CREDENTIALS
      let currentTx: { state: string; requiresCredentials?: { kind: string } } | undefined;
      for (let i = 0; i < 20; i++) {
        const checkRes = await fetch(`${base}/api/commissioning/sessions/${session.commissioningId}`, {
          headers,
        });
        currentTx = (await checkRes.json()) as {
          state: string;
          requiresCredentials?: { kind: string };
        };
        if (currentTx.state === 'OBTAIN_NETWORK_CREDENTIALS') break;
        await new Promise((r) => setTimeout(r, 20));
      }
      expect(currentTx?.state).toBe('OBTAIN_NETWORK_CREDENTIALS');
      expect(currentTx?.requiresCredentials?.kind).toBe('wifi');

      // 3. Provide Wi-Fi credentials
      const credRes = await fetch(
        `${base}/api/commissioning/sessions/${session.commissioningId}/credentials`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({ ssid: 'HausMain', password: 'validPassword123' }),
        },
      );
      expect(credRes.status).toBe(202);

      // 4. Poll until DONE state
      let finalTx: { state: string; events: CommissioningEvent[] } | undefined;
      for (let i = 0; i < 30; i++) {
        const checkRes = await fetch(`${base}/api/commissioning/sessions/${session.commissioningId}`, {
          headers,
        });
        finalTx = (await checkRes.json()) as { state: string; events: CommissioningEvent[] };
        if (finalTx.state === 'DONE') break;
        await new Promise((r) => setTimeout(r, 25));
      }
      expect(finalTx?.state).toBe('DONE');

      const eventTypes = finalTx?.events.map((e) => e.type) ?? [];
      expect(eventTypes).toContain('secure_session.started');
      expect(eventTypes).toContain('network.provisioning');
      expect(eventTypes).toContain('network.provisioned');
    } finally {
      await app.close();
    }
  });
});
