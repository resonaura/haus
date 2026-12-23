/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { describe, expect, it } from 'vitest';
import { HubAuthService } from '../../src/auth/service.js';

const phone = { clientId: 'phone', clientName: 'Phone', role: 'admin' as const };

function hub() {
  const auth = new HubAuthService({ hubId: 'hub-1', homeId: 'home-1', hubName: 'Test' });
  const approve = () => {
    const { sessionId, challengeCode } = auth.createChallenge();
    return auth.confirmChallenge({ sessionId, challengeCode, client: phone });
  };
  return { auth, approve };
}

describe('a grant that lets a client in', () => {
  it('is one that this hub gave, and not one that a client wrote', async () => {
    const { auth, approve } = hub();
    await auth.pair(approve());
    // All of this but the number is public: the hub tells its identity to everybody.
    const forged = {
      grantId: 'pair-grant-1-1',
      hubId: 'hub-1',
      homeId: 'home-1',
      clientId: 'stranger',
      clientName: 'Stranger',
      clientRole: 'admin' as const,
      issuedAt: Date.now(),
      revoked: false,
    };
    await expect(auth.pair(forged)).rejects.toThrow('invalid_pairing_grant');
  });

  it('lets in the client and the role that were approved, whatever comes back with it', async () => {
    const { auth, approve } = hub();
    await auth.pair(approve());
    const { sessionId, challengeCode } = auth.createChallenge();
    const grant = auth.confirmChallenge({
      sessionId,
      challengeCode,
      client: { clientId: 'watch', clientName: 'Watch', role: 'member' },
    });
    const { session } = await auth.pair({ ...grant, clientRole: 'admin', clientId: 'other' });
    expect(session).toMatchObject({ clientId: 'watch', clientRole: 'member' });
  });

  it('works once', async () => {
    const { auth, approve } = hub();
    const grant = approve();
    await auth.pair(grant);
    await expect(auth.pair(grant)).rejects.toThrow('invalid_pairing_grant');
  });
});
