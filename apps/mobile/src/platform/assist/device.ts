/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import * as Battery from 'expo-battery';
import * as Network from 'expo-network';
import { Dimensions, Platform } from 'react-native';
import type { AssistDevice } from '@haus/client/assist';
import { DEVICE_SERVICE_TYPES } from '@haus/core/assist';
import { isLocalTarget } from '@haus/core/pairing';
import { listenOnNetwork, type ListenLimits } from './listen';

/** iOS looks only for services that `app.json` declares. Android runs few searches at a time. */
const LIMITS: ListenLimits =
  Platform.OS === 'ios' ? { allowed: new Set(DEVICE_SERVICE_TYPES), atOnce: 24 } : { atOnce: 8 };

const LOCAL = new Set<Network.NetworkStateType | undefined>([
  Network.NetworkStateType.WIFI,
  Network.NetworkStateType.ETHERNET,
]);

const atHome = (hub: string): boolean => {
  try {
    return isLocalTarget(new URL(hub).hostname.replace(/^\[|\]$/g, ''));
  } catch {
    return false;
  }
};

/** What this phone or tablet can do for the hub at `hubUrl`, and whether it is fit for it now. */
export function openAssistDevice(hubUrl: () => string | undefined): AssistDevice {
  const { width, height } = Dimensions.get('window');
  return {
    surface: Math.min(width, height) >= 600 ? 'tablet' : 'phone',
    async conditions() {
      const [network, power] = await Promise.all([
        Network.getNetworkStateAsync(),
        Battery.getPowerStateAsync(),
      ]);
      const { batteryLevel, batteryState, lowPowerMode } = power;
      return {
        network: !network.isConnected
          ? 'none'
          : LOCAL.has(network.type) && atHome(hubUrl() ?? '')
            ? 'lan'
            : 'other',
        charging:
          batteryState === Battery.BatteryState.CHARGING ||
          batteryState === Battery.BatteryState.FULL,
        saver: lowPowerMode,
        // A simulator and a device without a battery say -1.
        ...(batteryLevel >= 0 ? { level: Math.min(1, batteryLevel) } : {}),
      };
    },
    watch(changed) {
      const subscriptions = [
        Network.addNetworkStateListener(changed),
        Battery.addBatteryStateListener(changed),
        Battery.addLowPowerModeListener(changed),
      ];
      return () => subscriptions.forEach((subscription) => subscription.remove());
    },
    async listen(request, signal) {
      const bonjour = await import('@dawidzawada/bonjour-zeroconf');
      if (!(await bonjour.requestLocalNetworkPermission()))
        throw new Error('local_network_not_allowed');
      return listenOnNetwork(request, signal, LIMITS, (id) => new bonjour.BonjourScanner({ id }));
    },
  };
}
