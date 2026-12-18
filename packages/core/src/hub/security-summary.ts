/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { ConnectionSecurity } from '../protocol/security.js';

export type HubSecurityState = 'hybrid-verified' | 'legacy-restricted' | 'unknown';
export type HubSecurityMigration = 'upgraded' | 'unavailable' | 'deferred' | 'already-secure';

export interface HubSecuritySnapshot {
  readonly embedded?: boolean;
  readonly security?: ConnectionSecurity;
  readonly securityState?: HubSecurityState;
  readonly securityMigration?: HubSecurityMigration;
}

export function isLoopbackHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    return url.protocol === 'http:' && ['localhost', '127.0.0.1', '::1'].includes(host);
  } catch {
    return false;
  }
}

export function resolveHubSecurityState(
  hasSavedCredentials: boolean,
  trustedTransport: boolean,
  security?: ConnectionSecurity,
): HubSecurityState {
  if (
    security?.certificateAuthenticated &&
    security.keyEstablishment === 'hybrid' &&
    security.negotiatedGroup === 'X25519MLKEM768' &&
    security.negotiatedGroupEvidence &&
    !security.resumed
  )
    return 'hybrid-verified';
  return hasSavedCredentials && !trustedTransport ? 'legacy-restricted' : 'unknown';
}

export function describeHubSecurity(snapshot: HubSecuritySnapshot | undefined): {
  readonly title: string;
  readonly detail: string;
} {
  if (snapshot?.securityState === 'hybrid-verified' && snapshot.security) {
    const authentication =
      snapshot.security.authentication === 'classical-certificate'
        ? 'classical certificate authentication'
        : snapshot.security.authentication;
    const groupEvidence =
      snapshot.security.negotiatedGroupEvidence === 'constrained'
        ? ' (constrained by this client)'
        : '';
    return {
      title: 'Encrypted · hybrid key establishment',
      detail: `${snapshot.security.protocol} · ${snapshot.security.negotiatedGroup}${groupEvidence} · ${authentication}`,
    };
  }
  if (
    snapshot?.embedded &&
    snapshot.security?.certificateAuthenticated &&
    snapshot.security.keyEstablishment === 'classical' &&
    snapshot.security.peerFingerprint256
  )
    return {
      title: 'Encrypted · classical TLS',
      detail: 'Certificate pinned. Post-quantum pairing unavailable.',
    };
  if (snapshot?.securityState === 'legacy-restricted') {
    const detail =
      snapshot.securityMigration === 'deferred'
        ? 'Hybrid upgrade deferred; the saved session remains on this device and no token was sent over remote HTTP.'
        : snapshot.securityMigration === 'unavailable'
          ? 'The Hub has not offered hybrid TLS; the saved session remains on this device.'
          : 'No hybrid transport is verified; cleartext Hub access is limited to loopback.';
    return { title: 'Restricted legacy transport', detail };
  }
  return {
    title: 'Security not verified',
    detail: 'No current hybrid TLS handshake has been verified.',
  };
}
