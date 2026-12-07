/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import {
  authorizeMediaAction,
  sanitizeMediaReceivers,
  type HubMediaReceiverConfig,
  type MediaActorContext,
} from '@haus/core/media';
import type { HubReceiverCoordinator, ReceiverCoordinatorStatus } from '@haus/media';
import type { IPreferencesService } from '../preferences/preferences.controller.js';
import type { MediaClusterBridge } from './cluster-bridge.js';
import type { HubReceiverOutputSink } from './receiver-output.js';

/** Authorizes, persists, applies (including multi-output sink sync), and cluster-broadcasts Hub receiver config. */
export async function reconfigureLocalReceiver(input: {
  readonly receiver?: HubReceiverCoordinator;
  readonly outputSink?: HubReceiverOutputSink;
  readonly preferencesService?: IPreferencesService;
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

  const sanitizedMap = sanitizeMediaReceivers({ [input.next.hubId]: input.next });
  const normalized = sanitizedMap[input.next.hubId] ?? input.next;

  input.outputSink?.updateConfig(normalized);

  if (input.preferencesService) {
    const snap = await input.preferencesService.get().catch(() => undefined);
    if (snap) {
      const existing = sanitizeMediaReceivers(snap.value?.mediaReceivers);
      await input.preferencesService
        .patch(snap.revision, {
          mediaReceivers: { ...existing, [normalized.hubId]: normalized },
        })
        .catch(() => undefined);
    }
  }

  const res = await input.receiver?.reconfigure(normalized);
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
