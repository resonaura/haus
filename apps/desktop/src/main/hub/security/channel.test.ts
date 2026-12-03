/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { expect, it, vi } from 'vitest';
import type { HttpFetch } from '@haus/ipc/http';
import { HYBRID_TLS_GROUP, type ConnectionSecurity } from '@haus/core/protocol';
import type { SecureHttpTrust } from '@haus/ipc/http';
import { HubSessionChannel } from './channel';

it('allows only unauthenticated identity hints over remote HTTP', async () => {
  const fallback: HttpFetch = vi.fn(async () => new Response('{}', { status: 200 }));
  const channel = new HubSessionChannel(fallback);
  try {
    await expect(channel.fetch('http://192.168.1.20/api/auth/identity')).resolves.toMatchObject({
      ok: true,
    });
    await expect(
      channel.fetch('http://192.168.1.20/api/auth/identity', {
        headers: { authorization: 'Bearer secret' },
      }),
    ).rejects.toThrow('hub_cleartext_credentials_rejected');
    await expect(
      channel.fetch('http://192.168.1.20/api/auth/resume', {
        method: 'POST',
        headers: { authorization: 'Bearer secret' },
        body: '{}',
      }),
    ).rejects.toThrow('hub_cleartext_credentials_rejected');
    expect(fallback).toHaveBeenCalledTimes(1);
  } finally {
    channel.close();
  }
});

it('keeps explicitly loopback HTTP usable for isolated and local compatibility', async () => {
  const fallback: HttpFetch = vi.fn(async () => new Response('{}', { status: 200 }));
  const channel = new HubSessionChannel(fallback);
  try {
    await expect(
      channel.fetch('http://127.0.0.1:8123/api/auth/resume', {
        method: 'POST',
        headers: { authorization: 'Bearer local' },
        body: '{}',
      }),
    ).resolves.toMatchObject({ ok: true });
    expect(fallback).toHaveBeenCalledTimes(1);
  } finally {
    channel.close();
  }
});

it('upgrades remote pairing before challenge requests and pins the verified Hub identity', async () => {
  const baseUrl = 'http://192.168.1.20:8790';
  const secureOrigin = 'https://192.168.1.20:9443';
  const fingerprint = 'AA:'.repeat(31) + 'AA';
  const security: ConnectionSecurity = {
    version: 1,
    protocol: 'TLSv1.3',
    negotiatedGroup: HYBRID_TLS_GROUP,
    negotiatedGroupEvidence: 'observed',
    keyEstablishment: 'hybrid',
    certificateAuthenticated: true,
    authentication: 'classical-certificate',
    resumed: false,
    peerFingerprint256: fingerprint,
  };
  const fallback: HttpFetch = vi.fn(async () =>
    Response.json({
      hub: { hubId: 'hub-1', homeId: 'home-1', name: 'Haus' },
      securityUpgrade: {
        version: 1,
        httpsPort: 9443,
        negotiatedGroupRequired: HYBRID_TLS_GROUP,
        authentication: 'classical-certificate',
      },
    }),
  );
  const secureRequests: string[] = [];
  const clients: Array<{
    readonly trust: SecureHttpTrust;
    readonly close: ReturnType<typeof vi.fn>;
  }> = [];
  const channel = new HubSessionChannel(fallback, (trust) => {
    const close = vi.fn();
    clients.push({ trust, close });
    return {
      security,
      fetch: vi.fn(async (input) => {
        secureRequests.push(String(input));
        if (String(input) === `${secureOrigin}/api/auth/challenge`)
          return Response.json({ sessionId: 'challenge-1', firstOnboarding: true });
        return Response.json({ hub: { hubId: 'hub-1', homeId: 'home-1', name: 'Haus' } });
      }),
      close,
    };
  });

  try {
    const route = await channel.preparePairing(baseUrl);
    expect(route).toMatchObject({
      baseUrl: secureOrigin,
      hubId: 'hub-1',
      homeId: 'home-1',
      transportTrust: {
        origin: secureOrigin,
        peerFingerprint256: fingerprint,
        policy: 'hybrid-required',
      },
    });
    expect(fallback).toHaveBeenCalledTimes(1);
    expect(clients).toHaveLength(2);
    expect(clients[0]?.trust.expectedFingerprint256).toBeUndefined();
    expect(clients[1]?.trust.expectedFingerprint256).toBe(fingerprint);
    expect(clients[0]?.close).toHaveBeenCalledOnce();

    await channel.fetch(`${secureOrigin}/api/auth/challenge`, { method: 'POST', body: '{}' });
    expect(secureRequests).toEqual([
      `${secureOrigin}/api/auth/identity`,
      `${secureOrigin}/api/auth/identity`,
      `${secureOrigin}/api/auth/challenge`,
    ]);
    await expect(
      channel.fetch(`${baseUrl}/api/auth/challenge`, { method: 'POST', body: '{}' }),
    ).rejects.toThrow('hub_cleartext_credentials_rejected');
    expect(fallback).toHaveBeenCalledTimes(1);
  } finally {
    channel.close();
  }
});

it('rejects remote pairing when the Hub offers no hybrid HTTPS listener', async () => {
  const fallback: HttpFetch = vi.fn(async () =>
    Response.json({
      hub: { hubId: 'hub-1', homeId: 'home-1' },
    }),
  );
  const channel = new HubSessionChannel(fallback);
  try {
    await expect(channel.preparePairing('http://192.168.1.20:8790')).rejects.toThrow(
      'hub_secure_pairing_unavailable',
    );
    expect(fallback).toHaveBeenCalledTimes(1);
  } finally {
    channel.close();
  }
});

it('rejects a different Hub identity at the secure endpoint before pairing', async () => {
  const fallback: HttpFetch = vi.fn(async () =>
    Response.json({
      hub: { hubId: 'hub-1', homeId: 'home-1' },
      securityUpgrade: {
        version: 1,
        httpsPort: 9443,
        negotiatedGroupRequired: HYBRID_TLS_GROUP,
        authentication: 'classical-certificate',
      },
    }),
  );
  const secureFetch: HttpFetch = vi.fn(async () =>
    Response.json({
      hub: { hubId: 'hub-2', homeId: 'home-2' },
    }),
  );
  const channel = new HubSessionChannel(fallback, () => ({
    security: {
      version: 1,
      protocol: 'TLSv1.3',
      negotiatedGroup: HYBRID_TLS_GROUP,
      negotiatedGroupEvidence: 'observed',
      keyEstablishment: 'hybrid',
      certificateAuthenticated: true,
      authentication: 'classical-certificate',
      resumed: false,
      peerFingerprint256: 'BB:'.repeat(31) + 'BB',
    },
    fetch: secureFetch,
    close: vi.fn(),
  }));
  try {
    await expect(channel.preparePairing('http://192.168.1.20:8790')).rejects.toThrow(
      'hub_identity_changed_during_upgrade',
    );
    expect(secureFetch).toHaveBeenCalledTimes(1);
  } finally {
    channel.close();
  }
});

it('keeps the active verified channel when fresh pairing fails identity pinning', async () => {
  const previousOrigin = 'https://192.168.1.10:9443';
  const baseUrl = 'http://192.168.1.20:8790';
  const secureOrigin = 'https://192.168.1.20:9443';
  const previousFingerprint = '11:'.repeat(31) + '11';
  const nextFingerprint = '22:'.repeat(31) + '22';
  const fallback: HttpFetch = vi.fn(async () =>
    Response.json({
      hub: { hubId: 'hub-next', homeId: 'home-next' },
      securityUpgrade: {
        version: 1,
        httpsPort: 9443,
        negotiatedGroupRequired: HYBRID_TLS_GROUP,
        authentication: 'classical-certificate',
      },
    }),
  );
  const clients: Array<{
    readonly trust: SecureHttpTrust;
    readonly close: ReturnType<typeof vi.fn>;
  }> = [];
  const channel = new HubSessionChannel(fallback, (trust) => {
    const close = vi.fn();
    clients.push({ trust, close });
    const previous = trust.origin === previousOrigin;
    const pinnedNext = trust.expectedFingerprint256 === nextFingerprint;
    const security: ConnectionSecurity = {
      version: 1,
      protocol: 'TLSv1.3',
      negotiatedGroup: HYBRID_TLS_GROUP,
      negotiatedGroupEvidence: 'observed',
      keyEstablishment: 'hybrid',
      certificateAuthenticated: true,
      authentication: 'classical-certificate',
      resumed: false,
      peerFingerprint256: previous ? previousFingerprint : nextFingerprint,
    };
    return {
      security,
      fetch: vi.fn(async () =>
        Response.json({
          hub: pinnedNext
            ? { hubId: 'attacker', homeId: 'other-home' }
            : previous
              ? { hubId: 'hub-previous', homeId: 'home-previous' }
              : { hubId: 'hub-next', homeId: 'home-next' },
        }),
      ),
      close,
    };
  });
  const previousTrust = {
    version: 1 as const,
    policy: 'hybrid-required' as const,
    origin: previousOrigin,
    peerFingerprint256: previousFingerprint,
    verifiedAt: 1,
  };
  channel.useTrust(previousTrust);
  const activeClient = clients[0];

  try {
    await expect(channel.preparePairing(baseUrl)).rejects.toThrow(
      'hub_identity_changed_during_upgrade',
    );
    expect(channel.security?.peerFingerprint256).toBe(previousFingerprint);
    expect(activeClient?.close).not.toHaveBeenCalled();
    expect(clients.slice(1).every((client) => client.close.mock.calls.length === 1)).toBe(true);
  } finally {
    channel.close();
  }
});
