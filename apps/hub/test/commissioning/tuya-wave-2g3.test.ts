/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { createServer, type Server } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import type { IntegrationFlowSession } from '@haus/core';
import { TuyaClient, normalizeTuyaEndpoint } from '../../src/commissioning/tuya/client.js';
import {
  createTuyaFlowHandler,
  type PendingTuyaAuthorization,
  type TuyaFlowSessionState,
} from '../../src/commissioning/tuya/flow.js';

function startTuyaSim(
  handler: (url: URL, method: string) => {
    status: number;
    headers?: Record<string, string>;
    body: unknown;
  },
): Promise<{ server: Server; url: string }> {
  return new Promise((resolve) => {
    const server = createServer((req, res) => {
      const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
      const out = handler(reqUrl, req.method ?? 'GET');
      res.writeHead(out.status, { 'content-type': 'application/json', ...out.headers });
      res.end(JSON.stringify(out.body));
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        server,
        url: `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`,
      });
    });
  });
}

describe('Wave 2G.3 Tuya security, QR lifecycle & rate-limit simulator', () => {
  const servers: Server[] = [];

  afterEach(async () => {
    while (servers.length > 0) {
      const s = servers.pop()!;
      await new Promise<void>((resolve) => s.close(() => resolve()));
    }
  });

  it('rejects insecure remote HTTP endpoints and reports COMMERCIAL_AUTH_PENDING without HAUS client ID', () => {
    expect(() => normalizeTuyaEndpoint('http://apigw.iotbing.com')).toThrow(
      'insecure_cloud_endpoint',
    );
    expect(
      normalizeTuyaEndpoint('http://127.0.0.1:41234/', { allowLoopbackHttp: true }),
    ).toBe('http://127.0.0.1:41234');
    const prodClient = new TuyaClient({ authMode: 'production', env: {} });
    expect(prodClient.getVerificationStatus()).toBe('COMMERCIAL_AUTH_PENDING');
    expect(prodClient.getAuthorizationPolicy().authorized).toBe(false);
  });

  it('handles QR expiry, regenerate, cancel, and cross-user binding in the flow handler', async () => {
    let qrSeq = 0;
    const sim = await startTuyaSim((url, method) => {
      if (method === 'POST' && url.pathname.endsWith('/qrcode/tokens')) {
        qrSeq += 1;
        return { status: 200, body: { success: true, t: Date.now(), result: { qrcode: `QR_${qrSeq}` } } };
      }
      return { status: 200, body: { success: false, code: '1010', msg: 'pending' } };
    });
    servers.push(sim.server);

    const client = new TuyaClient({
      authMode: 'development',
      authBaseUrl: sim.url,
      allowInsecureLoopback: true,
      clientId: 'dev-sim-id',
      schema: 'dev-sim',
    });
    const flowStates = new Map<string, TuyaFlowSessionState>();
    const pendingCredentials = new Map<string, PendingTuyaAuthorization>();
    const handler = createTuyaFlowHandler({ getClient: () => client, flowStates, pendingCredentials });

    const startStep = await handler.start({
      flowId: 'f1',
      domain: 'tuya',
      source: 'user',
      options: {},
    });
    expect(startStep?.stepId).toBe('user');
    const sessionBase = (step: NonNullable<typeof startStep>): IntegrationFlowSession => ({
      flowId: 'f1',
      handler: 'tuya',
      source: 'user',
      currentStep: step,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    const scan1 = await handler.submit(sessionBase(startStep!), {
      stepId: 'user',
      values: { user_code: 'Code1' },
    });
    expect(scan1?.stepId).toBe('scan');
    // Bind session to user-1 and verify cross-user submission is rejected.
    flowStates.set('f1', { ...flowStates.get('f1')!, userId: 'user-1' });
    const crossUser = await handler.submit(sessionBase(scan1!), {
      stepId: 'scan',
      values: { userId: 'user-2' },
    });
    expect(crossUser?.descriptionPlaceholders?.code).toBe('user_mismatch');

    // Explicit regenerate refreshes QR without losing userCode.
    const scan2 = await handler.submit(sessionBase(scan1!), {
      stepId: 'scan',
      values: { regenerate: true },
    });
    expect(scan2?.stepId).toBe('scan');
    expect(qrSeq).toBe(2);

    // Expired QR forces refresh instead of polling stale token.
    flowStates.set('f1', { ...flowStates.get('f1')!, qrIssuedAt: Date.now() - 10 * 60_000 });
    const expired = await handler.submit(sessionBase(scan2!), {
      stepId: 'scan',
      values: {},
    });
    expect(expired?.descriptionPlaceholders?.code).toBe('qr_expired');
    expect(qrSeq).toBe(3);

    // Explicit cancel deletes pending state.
    const cancelled = await handler.submit(sessionBase(expired!), {
      stepId: 'scan',
      values: { cancel: true },
    });
    expect(cancelled?.descriptionPlaceholders?.code).toBe('cancelled');
    expect(flowStates.has('f1')).toBe(false);
  });

  it('respects HTTP 429 Retry-After cooldown and refuses requests during cooldown window', async () => {
    let hits = 0;
    const sim = await startTuyaSim(() => {
      hits += 1;
      return { status: 429, headers: { 'retry-after': '30' }, body: { success: false } };
    });
    servers.push(sim.server);

    const client = new TuyaClient({
      authMode: 'development',
      authBaseUrl: sim.url,
      allowInsecureLoopback: true,
      clientId: 'dev-sim-id',
      schema: 'dev-sim',
    });
    const session = client.createSession({
      user_code: 'Code1',
      endpoint: sim.url,
      terminal_id: 't1',
      uid: 'u1',
      token_info: {
        t: Date.now(),
        uid: 'u1',
        expire_time: 7200,
        access_token: 'acc',
        refresh_token: 'ref',
      },
    });
    await expect(session.queryHomes()).rejects.toThrow('tuya_http_429:');
    await expect(session.queryHomes()).rejects.toThrow('tuya_rate_limited:');
    expect(hits).toBe(1);
  });
});
