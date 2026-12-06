/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import type * as Hap from '@homebridge/hap-nodejs';
import type { Camera, Identity } from '../contracts.js';

const HAP_INFO_MAX_BYTES = 64;

/** Normalize a string for HAP AccessoryInformation characteristics (UTF-8 <= 64 bytes). */
export function hapText(
  value: string | undefined,
  maxBytes = HAP_INFO_MAX_BYTES,
): string | undefined {
  if (typeof value !== 'string') return undefined;
  const cleaned = value
    .replace(/\p{Cc}+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return undefined;
  if (Buffer.byteLength(cleaned, 'utf8') <= maxBytes) return cleaned;
  let result = '';
  let bytes = 0;
  for (const char of cleaned) {
    const size = Buffer.byteLength(char, 'utf8');
    if (bytes + size > maxBytes) break;
    result += char;
    bytes += size;
  }
  return result.trim() || undefined;
}

export interface CameraAccessoryInfo {
  readonly manufacturer: string;
  readonly model: string;
  readonly serialNumber: string;
  readonly name?: string;
}

/** Resolve real camera vendor, model, and canonical Haus ID for HAP AccessoryInformation. */
export function resolveCameraAccessoryInfo(
  camera: Camera,
  identity: Identity,
): CameraAccessoryInfo {
  return {
    manufacturer: hapText(camera.manufacturer) ?? 'Haus',
    model: hapText(camera.model) ?? 'IP Camera',
    serialNumber:
      hapText(camera.hausId) ?? hapText(camera.id) ?? identity.username.replaceAll(':', ''),
    ...(hapText(camera.name) ? { name: hapText(camera.name) } : {}),
  };
}

/** Keep HAP AccessoryInformation characteristics aligned with real camera metadata without re-pairing. */
export function syncAccessoryInformation(
  accessory: Hap.Accessory,
  hap: typeof Hap,
  camera: Camera,
  identity: Identity,
): void {
  const service = accessory.getService(hap.Service.AccessoryInformation);
  if (!service) return;
  const info = resolveCameraAccessoryInfo(camera, identity);
  const apply = (
    characteristic:
      | typeof hap.Characteristic.Manufacturer
      | typeof hap.Characteristic.Model
      | typeof hap.Characteristic.SerialNumber
      | typeof hap.Characteristic.Name,
    value: string,
  ) => {
    const current = service.getCharacteristic(characteristic);
    if (current.value !== value) current.updateValue(value);
  };
  apply(hap.Characteristic.Manufacturer, info.manufacturer);
  apply(hap.Characteristic.Model, info.model);
  apply(hap.Characteristic.SerialNumber, info.serialNumber);
  if (info.name) apply(hap.Characteristic.Name, info.name);
}
