/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { HubHardware, HubRadio } from '@haus/core/capabilities';

const RADIOS: readonly HubRadio[] = ['wifi', 'bluetooth', 'zigbee', 'thread'];

export interface HardwareProbeFs {
  exists(path: string): boolean;
  list(path: string): readonly string[];
}

const nodeFs: HardwareProbeFs = {
  exists: (path) => existsSync(path),
  list: (path) => (existsSync(path) ? readdirSync(path) : []),
};

function parseRadios(value: string): HubRadio[] {
  const wanted = new Set(
    value
      .split(',')
      .map((radio) => radio.trim().toLowerCase())
      .filter(Boolean),
  );
  return RADIOS.filter((radio) => wanted.has(radio));
}

/**
 * Radios an OS Hub can use itself. `HAUS_HUB_RADIOS` (comma list, may be empty) overrides
 * detection. Zigbee and Thread are only listed when configured: USB coordinators are owned by
 * their own runtimes today, not by the Hub process.
 */
export function detectHubHardware(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  fs: HardwareProbeFs = nodeFs,
): HubHardware {
  const mediaCapable = env.HAUS_HUB_MEDIA !== '0';
  const override = env.HAUS_HUB_RADIOS;
  if (override !== undefined) {
    return { platform: 'os', radios: parseRadios(override), mediaCapable };
  }
  const radios: HubRadio[] = [];
  if (platform === 'linux') {
    const wireless = fs
      .list('/sys/class/net')
      .some((name) => fs.exists(join('/sys/class/net', name, 'wireless')));
    if (wireless) radios.push('wifi');
    if (fs.list('/sys/class/bluetooth').length > 0) radios.push('bluetooth');
  } else if (platform === 'darwin' || platform === 'win32') {
    // Desktop hosts ship both radios; the OS mediates them for the Hub process.
    radios.push('wifi', 'bluetooth');
  }
  return { platform: 'os', radios, mediaCapable };
}
