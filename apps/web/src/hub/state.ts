/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import type { AssistHelper } from '@haus/client/assist';
import type { HomeController } from '@haus/client/session';
import type { ClientSessionView } from '@haus/core/auth';
import type { HubIdentity } from '@haus/core/pairing';
import type { WebPendingPairingInfo, WebTransportInfo } from '../api/client.js';

export type WebAppPhase = 'checking' | 'pairing' | 'loading' | 'ready';

export interface WebRuntimeState {
  readonly phase: WebAppPhase;
  readonly hub: HubIdentity | null;
  readonly transport: WebTransportInfo;
  readonly session: ClientSessionView | null;
  readonly pendingPairing: WebPendingPairingInfo | null;
  /** The open home. Its own state changes together with this one. */
  readonly home: HomeController | null;
  /** Who helps the hub. A browser cannot, and an administrator decides here who may. */
  readonly helpers: AssistHelper | null;
  readonly busy: boolean;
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
    home: null,
    helpers: null,
    busy: false,
    error: null,
    notice: null,
  };
}
