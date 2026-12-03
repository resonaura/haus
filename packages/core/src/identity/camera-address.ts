/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { formatAddress, parseAddress } from './address.js';

/** Old camera addresses remain references to the same durable identity. */
export function cameraAddressAliases(address: string): readonly string[] {
  const parsed = parseAddress(address);
  if (!parsed || (parsed.type !== 'camera' && parsed.type !== 'cameras')) return [];
  const canonical = formatAddress(parsed);
  return [...new Set([address, canonical, canonical.replace(/^camera::/, 'cameras::')])];
}

export function retainCameraAliases(
  aliases: Record<string, string>,
  id: string,
  address: string,
): void {
  const candidates = cameraAddressAliases(address);
  for (const candidate of candidates)
    if (aliases[candidate] !== undefined && aliases[candidate] !== id)
      throw Error('identity_address_conflict');
  for (const candidate of candidates) aliases[candidate] = id;
}
