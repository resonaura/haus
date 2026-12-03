/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import {
  authorizeMediaAction,
  type HubMediaReceiverConfig,
  type MediaActorContext,
} from '@haus/core/media';
import type { HubReceiverCoordinator, ReceiverCoordinatorStatus } from '@haus/media';
import type { MediaClusterBridge } from './cluster-bridge.js';

/** Authorizes, applies and cluster-broadcasts a local Hub receiver reconfiguration. */
export async function reconfigureLocalReceiver(input: {
  readonly receiver?: HubReceiverCoordinator;
  readonly clusterBridge?: MediaClusterBridge;
  readonly homeId: string;
  readonly next: HubMediaReceiverConfig;
  readonly actor?: MediaActorContext;
}): Promise<ReceiverCoordinatorStatus | undefined> {
  if (input.actor) {
    const auth = authorizeMediaAction({
      actor: input.actor,
      targetHomeId: input.homeId,
      targetDeviceId: `hub:${input.next.hubId}`,
      targetScope: 'home-existing',
      requiredPermission: 'media:configure-receivers',
    });
    if (!auth.allowed) throw new Error(auth.reason ?? 'unauthorized_receiver_config');
  }
  const res = await input.receiver?.reconfigure(input.next);
  if (res && input.clusterBridge?.hasTrustedPeers()) {
    void input.clusterBridge.broadcastReceiverAvailability({
      hubId: res.hubId,
      friendlyName: res.friendlyName,
      running: res.running,
      bindings: res.bindings as Record<string, unknown>,
      updatedAtMs: Date.now(),
    });
  }
  return res;
}
