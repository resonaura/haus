/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import {
  sanitizeSessionForRenderer,
  validateSessionCredentials,
  type ClientSessionCredentials,
  type ClientSessionView,
} from '@haus/core/auth';
import { validHubTransportTrust, type HubTransportTrust } from '@haus/core/protocol';
import type { PairingGrant } from '@haus/core/pairing';
import type { HttpFetch } from '@haus/ipc/http';
import { isRecord } from '@haus/core/record';
import { extractClusterUrls } from './cluster.js';
import type { HubSessionChannel } from './channel.js';
import { HubCredentialSaveError } from './errors.js';

export interface HubOnboardingStore {
  assertAvailable(): void;
  saveHubSession(credentials: ClientSessionCredentials): Promise<void>;
}

export interface HubOnboardingPorts {
  readonly store: HubOnboardingStore;
  readonly fetch: HttpFetch;
  readonly channel: HubSessionChannel;
  readonly now: () => number;
  readonly revoke: (credentials: ClientSessionCredentials) => Promise<void>;
}

export async function onboardHubSession(
  ports: HubOnboardingPorts,
  hubUrl: string,
  grant: PairingGrant,
  clusterUrls?: readonly string[],
  transportTrust?: HubTransportTrust,
): Promise<{ readonly credentials: ClientSessionCredentials; readonly view: ClientSessionView }> {
  ports.store.assertAvailable();
  const cleanHubUrl = hubUrl.replace(/\/+$/, '');
  if (
    transportTrust &&
    (!validHubTransportTrust(transportTrust) ||
      transportTrust.origin !== new URL(cleanHubUrl).origin)
  )
    throw new Error('invalid_pairing_transport_trust');
  ports.channel.useTrust(transportTrust);

  const response = await ports.fetch(`${cleanHubUrl}/api/auth/pair`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ grant }),
  });
  if (!response.ok) throw new Error(`Onboarding failed: HTTP ${response.status}`);

  const payload: unknown = await response.json();
  const record = isRecord(payload) ? payload : undefined;
  const received = validateSessionCredentials(record?.credentials);
  const session = record?.session;
  if (
    !received ||
    !isRecord(session) ||
    received.hubId !== grant.hubId ||
    received.homeId !== grant.homeId ||
    received.clientId !== grant.clientId ||
    session.sessionId !== received.sessionId
  )
    throw new Error('Invalid onboarding payload from Hub.');

  const extracted = extractClusterUrls(
    cleanHubUrl,
    clusterUrls,
    record && 'cluster' in record ? record.cluster : undefined,
  );
  const localCredentials = { ...received };
  delete localCredentials.transportTrust;
  const credentials: ClientSessionCredentials = {
    ...localCredentials,
    hubUrl: extracted.primaryUrl,
    ...(extracted.clusterUrls ? { clusterUrls: extracted.clusterUrls } : {}),
    ...(transportTrust ? { transportTrust } : {}),
  };
  try {
    await ports.store.saveHubSession(credentials);
  } catch {
    const revoked = await ports.revoke(credentials).then(
      () => true,
      () => false,
    );
    throw new HubCredentialSaveError(revoked);
  }
  return { credentials, view: sanitizeSessionForRenderer(received, ports.now()) };
}
