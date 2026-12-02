/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import type { DeviceRegistry } from '@haus/core';
import type { KelvinBounds } from '@haus/core/optimistic';
import type { LiveService } from '../../live/types.js';
import type { StandaloneHomePersistence } from '../home.persistence.js';
import { AdaptiveLightingEngine } from './service.js';

export function createAdaptiveLightingEngine(deps: {
  readonly devices: DeviceRegistry;
  readonly endpointStates: Map<string, Record<string, unknown>>;
  readonly persistence: Pick<StandaloneHomePersistence, 'save' | 'remove'>;
  readonly resolveEndpointId: (ref: string) => string;
  readonly executeDeviceCommand: (
    endpointId: string,
    capability: string,
    command: string,
    parameters?: Record<string, unknown>,
    dispatchTriggers?: boolean,
  ) => Promise<unknown>;
  readonly liveService?: LiveService;
  readonly onConfigChanged?: (resourceId: string) => void;
}): AdaptiveLightingEngine {
  return new AdaptiveLightingEngine({
    persistence: deps.persistence,
    resolveEndpointId: deps.resolveEndpointId,
    getEndpointBounds: (endpointId): KelvinBounds | undefined => {
      const endpoint = deps.devices.getEndpoint(endpointId)?.endpoint;
      const cap = endpoint?.capabilities.find(
        (c) => c.id === 'color_temp' || c.kind === 'color_temp',
      );
      if (!cap) return undefined;
      return {
        minKelvin: typeof cap.minimum === 'number' ? cap.minimum : 2000,
        maxKelvin: typeof cap.maximum === 'number' ? cap.maximum : 6500,
        ...(typeof cap.step === 'number' && cap.step > 1 ? { step: cap.step } : {}),
      };
    },
    getEndpointState: (endpointId) => deps.endpointStates.get(endpointId),
    isEndpointOn: (endpointId) => {
      const state = deps.endpointStates.get(endpointId);
      return state?.state === 'on' || state?.on_off === true;
    },
    isEndpointAvailable: (endpointId) => {
      const state = deps.endpointStates.get(endpointId);
      const endpoint = deps.devices.getEndpoint(endpointId)?.endpoint;
      if (!endpoint) return false;
      return state?.available !== false && state?.state !== 'unavailable';
    },
    isNativeOwned: (endpointId) => {
      const endpoint = deps.devices.getEndpoint(endpointId)?.endpoint;
      return Boolean(endpoint?.capabilities.some((cap) => cap.id === 'native_adaptive_lighting'));
    },
    dispatchCommand: (endpointId, capability, command, parameters) =>
      deps.executeDeviceCommand(endpointId, capability, command, parameters, false),
    publishAdaptiveChange: (endpointId) => {
      deps.liveService?.publish('devices');
      deps.onConfigChanged?.(`adaptive_lighting:${endpointId}`);
    },
  });
}
