/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { expect, it, vi } from 'vitest';
import type { ClientSessionCredentials } from '@haus/core/auth';
import type { PairingGrant } from '@haus/core/pairing';
import type { HttpFetch } from '@haus/ipc/http';
import { DesktopHubSessionManager } from '../../../src/hub-session.js';
import { HubSessionChannel } from '../../../src/hub/security/channel.js';

it('pairs over the verified origin and persists only locally verified transport trust', async () => {
  const secureUrl = 'https://192.168.5.117:9443';
  const transportTrust = {
    version: 1 as const,
    policy: 'hybrid-required' as const,
    origin: secureUrl,
    peerFingerprint256: 'DD:'.repeat(31) + 'DD',
    verifiedAt: 1_000_000,
  };
  const credentials: ClientSessionCredentials = {
    hubUrl: secureUrl,
    sessionId: 'session-1',
    sessionToken: 'session-token',
    refreshToken: 'refresh-token',
    hubId: 'hub-1',
    homeId: 'home-1',
    clientId: 'desktop-client',
    clientName: 'Haus Desktop',
    clientRole: 'admin',
    expiresAt: 5_000_000,
  };
  const grant: PairingGrant = {
    grantId: 'grant-1',
    hubId: 'hub-1',
    homeId: 'home-1',
    clientId: 'desktop-client',
    clientRole: 'admin',
    clientName: 'Haus Desktop',
    issuedAt: 1_000_000,
    expiresAt: 2_000_000,
    revoked: false,
  };
  let saved: ClientSessionCredentials | null = null;
  const store = {
    assertAvailable: vi.fn(),
    loadHubSession: vi.fn(async () => saved),
    saveHubSession: vi.fn(async (value: ClientSessionCredentials) => {
      saved = value;
    }),
    clearHubSession: vi.fn(async () => {
      saved = null;
    }),
  };
  const secureFetch: HttpFetch = vi.fn(async () =>
    Response.json({
      session: {
        sessionId: credentials.sessionId,
        hubId: credentials.hubId,
        homeId: credentials.homeId,
        clientId: credentials.clientId,
        clientRole: credentials.clientRole,
        clientName: credentials.clientName,
        issuedAt: 1_000_000,
        expiresAt: credentials.expiresAt,
        state: 'active',
      },
      credentials,
    }),
  );
  const fallback: HttpFetch = vi.fn(async () => {
    throw new Error('unexpected_cleartext_request');
  });
  const channel = new HubSessionChannel(fallback, () => ({ fetch: secureFetch, close: vi.fn() }));
  const manager = new DesktopHubSessionManager({
    store,
    emit: () => {},
    channel,
    now: () => 1_000_000,
  });

  try {
    await manager.onboard(secureUrl, grant, undefined, transportTrust);
    expect(secureFetch).toHaveBeenCalledWith(
      `${secureUrl}/api/auth/pair`,
      expect.objectContaining({ method: 'POST' }),
    );
    expect(fallback).not.toHaveBeenCalled();
    expect(saved).toMatchObject({ hubUrl: secureUrl, transportTrust });
  } finally {
    manager.closeTransport();
  }
});
