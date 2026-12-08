/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import type { ClientSessionView } from '@haus/core/auth';
import type { HubIdentity } from '@haus/core/pairing';
import { defaults, type Preferences } from '@haus/core/preferences';
import type { Snapshot } from '@haus/ha/types';
import type { WebPendingPairingInfo, WebTransportInfo } from '../api/client.js';

export type WebAppPhase = 'checking' | 'pairing' | 'loading' | 'ready';

export interface WebRuntimeState {
  readonly phase: WebAppPhase;
  readonly hub: HubIdentity | null;
  readonly transport: WebTransportInfo;
  readonly session: ClientSessionView | null;
  readonly pendingPairing: WebPendingPairingInfo | null;
  readonly snapshot: Snapshot | null;
  readonly preferences: Preferences;
  readonly preferenceStatus: 'syncing' | 'synced' | 'offline';
  readonly busy: boolean;
  readonly offline: boolean;
  readonly error: string | null;
  readonly notice: string | null;
}

export function createInitialWebRuntimeState(): WebRuntimeState {
  return {
    phase: 'checking',
    hub: null,
    transport: { secure: window.location.protocol === 'https:' },
    session: null,
    pendingPairing: null,
    snapshot: null,
    preferences: defaults,
    preferenceStatus: 'offline',
    busy: false,
    offline: false,
    error: null,
    notice: null,
  };
}
