/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { HomeAssistantConnection } from '@haus/ha/native/connection';
import { embeddedAddress } from '@haus/core/hub';
import { HUB_PAIRING_REQUIRED, type HubConnection } from '../hub/connection.js';
import { HubCredentialSaveError } from '../hub-session.js';
import type { NativeSession } from '../types.js';
import { normalizeServerUrl } from '../validation.js';
import type { HostHomeState } from './state.js';

export interface HostConnectionPorts {
  state: () => HostHomeState;
  update: (patch: Partial<HostHomeState>) => void;
  cancelDiscovery: () => void;
  stopPreferenceSync: () => void;
  loadHome: (session: NativeSession, kind: HostHomeState['sessionKind']) => Promise<void>;
  hub: Pick<HubConnection, 'connect' | 'disconnect'>;
  ha?: Pick<HomeAssistantConnection, 'connect' | 'disconnect'>;
  runtimeLabel?: string;
}

export async function connectHome(
  { address, code, explicitHa }: { address: string; code?: string; explicitHa: boolean },
  {
    state,
    update,
    cancelDiscovery,
    stopPreferenceSync,
    loadHome,
    hub,
    ha,
    runtimeLabel = 'desktop',
  }: HostConnectionPorts,
): Promise<void> {
  const kind = explicitHa ? 'home-assistant' : 'haus-hub';
  const current = state();
  if (current.session?.url === address && current.sessionKind === kind) return;
  let url: string;
  try {
    url =
      (!explicitHa ? embeddedAddress(address)?.address : undefined) ??
      normalizeServerUrl(address, explicitHa ? 'Home Assistant' : 'Haus Hub');
  } catch {
    update({
      error: explicitHa
        ? 'Enter the Home Assistant base address. Use HTTPS outside the local network.'
        : 'Enter the Haus Hub base address. Use HTTPS outside the local network.',
    });
    return;
  }

  cancelDiscovery();
  if (explicitHa) {
    if (!ha) {
      update({ error: 'Home Assistant sign-in requires a browser launch handler.' });
      return;
    }
    const session = await ha.connect(url);
    if (state().sessionKind === 'haus-hub') await hub.disconnect().catch(() => undefined);
    stopPreferenceSync();
    update({ pairingUrl: null, sessionKind: kind, preferenceStatus: 'offline' });
    await loadHome(session, kind);
    return;
  }

  if (code && state().pairingUrl !== url) return;
  try {
    const session = await hub.connect(url, code);
    if (ha && state().sessionKind === 'home-assistant')
      await ha.disconnect().catch(() => undefined);
    update({ pairingUrl: null, sessionKind: kind });
    await loadHome(session, kind);
  } catch (error) {
    if (error instanceof Error && error.message === 'hub_secure_pairing_unavailable') {
      update({
        pairingUrl: null,
        error: 'This Hub has not enabled verified hybrid HTTPS pairing. No pairing code was sent.',
      });
      return;
    }
    if (error instanceof Error && error.message === 'hybrid_tls_group_unobservable') {
      update({
        pairingUrl: null,
        error: `This ${runtimeLabel} runtime cannot verify the Hub’s hybrid TLS handshake. No pairing code was sent.`,
      });
      return;
    }
    if (error instanceof Error && error.message === 'hub_identity_changed_during_upgrade') {
      update({
        pairingUrl: null,
        error: 'The secure Hub identity did not match discovery. Pairing was stopped.',
      });
      return;
    }
    if (error instanceof Error && error.message === HUB_PAIRING_REQUIRED) {
      update({ pairingUrl: url });
      return;
    }
    update({ pairingUrl: null });
    if (
      error instanceof HubCredentialSaveError ||
      (error instanceof Error && error.message === 'That pairing code is not correct. Start again.')
    ) {
      update({ error: error.message });
      return;
    }
    throw error;
  }
}

export async function reconnectHome(ports: {
  readonly state: () => HostHomeState;
  readonly hub: Pick<HubConnection, 'connected' | 'reconnect'>;
  readonly ha?: Pick<HomeAssistantConnection, 'connected' | 'getSession'>;
  readonly loadHome: (session: NativeSession, kind: HostHomeState['sessionKind']) => Promise<void>;
  readonly clearSession: () => void;
}): Promise<void> {
  const { session, sessionKind } = ports.state();
  if (!session) return;
  if (sessionKind === 'home-assistant' && ports.ha) {
    const haSession = await ports.ha.getSession();
    if (haSession && ports.ha.connected) await ports.loadHome(haSession, 'home-assistant');
    else if (!haSession) ports.clearSession();
    return;
  }
  const next = ports.hub.connected ? session : await ports.hub.reconnect();
  if (next && ports.hub.connected) await ports.loadHome(next, 'haus-hub');
  else if (!next) ports.clearSession();
}
