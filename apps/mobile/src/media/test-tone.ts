/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { MEDIA_API_PATHS, type PhysicalMediaDevice } from '@haus/core/media';
import type { HausAction } from '@haus/ha/types';

function isHaTestToneFallback(value: unknown): value is {
  readonly deliveredVia: 'ha-media-player-fallback';
  readonly haEntityId: string;
  readonly chimeUrl: string;
} {
  return (
    typeof value === 'object' &&
    value !== null &&
    'deliveredVia' in value &&
    value.deliveredVia === 'ha-media-player-fallback' &&
    'haEntityId' in value &&
    typeof value.haEntityId === 'string' &&
    value.haEntityId.length > 0 &&
    'chimeUrl' in value &&
    typeof value.chimeUrl === 'string' &&
    value.chimeUrl.length > 0
  );
}

export async function dispatchMobileSafeTestTone(
  targetDeviceId: string,
  role: string,
  devices: readonly PhysicalMediaDevice[],
  bridge: {
    readonly requestHub?: (
      method: 'GET' | 'POST' | 'PATCH',
      path: string,
      body?: Record<string, unknown>,
    ) => Promise<unknown>;
    readonly triggerActions?: (actions: readonly HausAction[]) => Promise<void>;
  },
  reportError: (err: unknown) => void,
): Promise<void> {
  if (!bridge.requestHub) return;
  const dev = devices.find((d) => d.id === targetDeviceId);
  const entityId = dev?.entityIds[0];
  const haDeviceId = dev?.haDeviceId;
  const audioSinkSelector = dev?.endpoints.find(
    (e) => e.protocol === 'physical',
  )?.audioSinkSelector;
  const resolvedTargetId =
    !targetDeviceId.startsWith('physical:') &&
    dev?.preferredProtocol === 'physical' &&
    audioSinkSelector
      ? `physical:${audioSinkSelector}`
      : targetDeviceId;
  try {
    const res = await bridge.requestHub('POST', MEDIA_API_PATHS.testTone, {
      targetDeviceId: resolvedTargetId,
      ...(entityId ? { entityId } : {}),
      ...(haDeviceId ? { haDeviceId } : {}),
      ...(audioSinkSelector ? { audioSinkSelector } : {}),
      role,
      levelDbfs: -24,
    });
    if (isHaTestToneFallback(res) && bridge.triggerActions) {
      await bridge.triggerActions([
        {
          domain: 'media_player',
          service: 'play_media',
          target: { entity_id: res.haEntityId },
          service_data: {
            media_content_id: res.chimeUrl,
            media_content_type: 'music',
            announce: true,
          },
        },
      ]);
    }
  } catch (err) {
    reportError(err);
  }
}

export function createMobileTestToneHandlers(
  devices: readonly PhysicalMediaDevice[],
  getBridge: () => {
    readonly requestHub?: (
      method: 'GET' | 'POST' | 'PATCH',
      path: string,
      body?: Record<string, unknown>,
    ) => Promise<unknown>;
    readonly triggerActions?: (actions: readonly HausAction[]) => Promise<void>;
  },
  reportError: (err: unknown) => void,
): {
  readonly onTestChannelTone: (targetDeviceId: string, role: string) => void;
  readonly onTestPhysicalOutput: (outputId: string, role?: string) => void;
} {
  return {
    onTestChannelTone: (targetDeviceId, role) => {
      void dispatchMobileSafeTestTone(targetDeviceId, role, devices, getBridge(), reportError);
    },
    onTestPhysicalOutput: (outputId, role = 'MONO') => {
      void dispatchMobileSafeTestTone(
        `physical:${outputId}`,
        role,
        devices,
        getBridge(),
        reportError,
      );
    },
  };
}
