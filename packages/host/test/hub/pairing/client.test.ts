/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { expect, it, vi } from 'vitest';
import type { HttpFetch } from '@haus/ipc/http';
import type { HubTransportTrust } from '@haus/core/protocol';
import { HubPairingClient } from '../../../src/hub/pairing/client.js';

it('keeps every fresh pairing request on the verified HTTPS route', async () => {
  const requestUrl = 'http://192.168.1.20:8790';
  const secureUrl = 'https://192.168.1.20:9443';
  const transportTrust: HubTransportTrust = {
    version: 1,
    policy: 'hybrid-required',
    origin: secureUrl,
    peerFingerprint256: 'CC:'.repeat(31) + 'CC',
    verifiedAt: 10,
  };
  const grant = {
    grantId: 'grant-1',
    hubId: 'hub-1',
    homeId: 'home-1',
    clientId: 'desktop-client',
    clientRole: 'admin',
    clientName: 'Haus Desktop',
    issuedAt: 1,
    expiresAt: 100,
    revoked: false,
  };
  const requests: string[] = [];
  const fetchFn: HttpFetch = vi.fn(async (input, init) => {
    const url = String(input);
    requests.push(url);
    if (url.endsWith('/api/auth/challenge'))
      return Response.json({
        sessionId: 'challenge-1',
        firstOnboarding: true,
        challengeCode: 'ABCD1234',
      });
    if (url.endsWith('/api/auth/confirm')) {
      const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
      const clientId =
        body &&
        typeof body === 'object' &&
        'client' in body &&
        body.client &&
        typeof body.client === 'object' &&
        'clientId' in body.client &&
        typeof body.client.clientId === 'string'
          ? body.client.clientId
          : undefined;
      return Response.json({ grant: { ...grant, clientId } });
    }
    throw new Error(`unexpected_pairing_request:${url}`);
  });
  const manager = {
    preparePairing: vi.fn(async () => ({
      baseUrl: secureUrl,
      hubId: 'hub-1',
      homeId: 'home-1',
      hubName: 'Haus',
      transportTrust,
    })),
    onboard: vi.fn(async () => ({
      sessionId: 'session-1',
      hubId: 'hub-1',
      homeId: 'home-1',
      clientId: 'desktop-client',
      clientRole: 'admin' as const,
      clientName: 'Haus Desktop',
      issuedAt: 1,
      expiresAt: 100,
      state: 'active' as const,
    })),
  };
  const pairing = new HubPairingClient(manager, fetchFn);

  await expect(pairing.connect(requestUrl)).resolves.toBe('Haus');
  expect(manager.preparePairing).toHaveBeenCalledWith(requestUrl);
  expect(requests).toEqual([`${secureUrl}/api/auth/challenge`, `${secureUrl}/api/auth/confirm`]);
  expect(manager.onboard).toHaveBeenCalledWith(
    secureUrl,
    expect.objectContaining({
      grantId: grant.grantId,
      hubId: grant.hubId,
      homeId: grant.homeId,
      clientId: expect.stringMatching(/^desktop-/),
    }),
    undefined,
    transportTrust,
  );
});
