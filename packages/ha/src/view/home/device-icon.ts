/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { securityIcon } from '../device-state.js';
import { isScaleReading } from '../device-telemetry.js';
import type { HausAccessory } from '../types.js';
import { isKettle } from '../water-heater.js';

export interface DeviceBrandIconMetadata {
  readonly name: string;
  readonly primaryEntityId: string;
  readonly category: HausAccessory['category'];
  readonly manufacturer?: string | null;
  readonly model?: string | null;
  readonly deviceType?: string;
  readonly deviceClass?: string;
  readonly powerStrip: boolean;
  readonly buttonController: boolean;
  readonly physicalHub: boolean;
  readonly securityIconKey?: string;
  readonly isScale: boolean;
  readonly isKettle: boolean;
}

export function toDeviceBrandIconInput(accessory: HausAccessory): DeviceBrandIconMetadata {
  return {
    name: accessory.name,
    primaryEntityId: accessory.primaryEntityId,
    category: accessory.category,
    manufacturer: accessory.manufacturer,
    model: accessory.model,
    deviceType: accessory.deviceType,
    deviceClass:
      typeof accessory.state.attributes.device_class === 'string'
        ? accessory.state.attributes.device_class
        : undefined,
    powerStrip: Boolean(accessory.powerStrip),
    buttonController: Boolean(accessory.buttonController),
    physicalHub: Boolean(accessory.physicalHub),
    securityIconKey: securityIcon(accessory.state) ?? undefined,
    isScale: isScaleReading(accessory.state, {
      id: accessory.deviceId ?? '',
      name: accessory.name,
      model: accessory.model,
    }),
    isKettle: accessory.primaryEntityId.startsWith('water_heater.') && isKettle(accessory),
  };
}
