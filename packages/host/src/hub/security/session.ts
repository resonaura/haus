/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import type { ClientSessionCredentials } from '@haus/core/auth';
import type { HubSessionEvent } from '../../hub-session.js';
import type { NativeEvent, NativeSession } from '../../types.js';
import type { HubSecuritySnapshot } from '@haus/core/hub';

export function createHubNativeSession(
  url: string,
  name: string,
  security: HubSecuritySnapshot,
): NativeSession {
  return { url, name, kind: 'haus-hub', ...security };
}

export function emitHubSessionEvent(
  event: HubSessionEvent,
  emit: (event: NativeEvent) => void,
): void {
  const security = {
    ...(event.embedded ? { embedded: true } : {}),
    ...(event.security ? { security: event.security } : {}),
    ...(event.securityState ? { securityState: event.securityState } : {}),
    ...(event.securityMigration ? { securityMigration: event.securityMigration } : {}),
  };
  if (event.status === 'connected') emit({ type: 'connection', status: 'connected', ...security });
  else if (event.status === 'connecting')
    emit({ type: 'connection', status: 'connecting', ...security });
  else if (event.status === 'disconnected' && event.error === 'hub_unreachable')
    emit({ type: 'connection', status: 'reconnecting', ...security });
  else if (event.error)
    emit({ type: 'connection', status: 'disconnected', error: event.error, ...security });
}

export function sessionBearer(credentials: ClientSessionCredentials | null): {
  url: string;
  token: string;
  clusterUrls?: readonly string[];
  tls?: { expectedFingerprint256: string };
} | null {
  return credentials
    ? {
        url: credentials.hubUrl.replace(/\/+$/, ''),
        token: credentials.sessionToken,
        ...(credentials.transportTrust
          ? {
              tls: { expectedFingerprint256: credentials.transportTrust.peerFingerprint256 },
            }
          : {}),
        ...(credentials.clusterUrls ? { clusterUrls: credentials.clusterUrls } : {}),
      }
    : null;
}
