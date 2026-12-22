/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { Bonjour, type Service } from 'bonjour-service';
import type { DiscoveredHomeKitItem } from './flow-entries.js';

export function selectIPv4Address(service: Service): string | undefined {
  const addresses = service.addresses ?? [];
  return (
    addresses.find((a) => /^\d+\.\d+\.\d+\.\d+$/.test(a) && !a.startsWith('127.')) ??
    addresses[0] ??
    service.host
  );
}

export function discoverLocalHomeKitAccessories(
  timeoutMs = 1500,
): Promise<DiscoveredHomeKitItem[]> {
  return new Promise((resolve) => {
    const found = new Map<string, DiscoveredHomeKitItem>();
    let bonjour: Bonjour | undefined;
    try {
      bonjour = new Bonjour();
      const browser = bonjour.find({ type: 'hap' }, (service: Service) => {
        const txt = (service.txt ?? {}) as Record<string, string | undefined>;
        const id = (txt.id ?? txt.ID ?? '').toUpperCase();
        const address = selectIPv4Address(service);
        if (!id || !address || !service.port) return;
        const sf = parseInt(txt.sf ?? '1', 10);
        const ci = parseInt(txt.ci ?? '1', 10);
        const cNum = parseInt(txt['c#'] ?? '1', 10);
        found.set(id, {
          id,
          name: service.name || txt.md || id,
          model: txt.md,
          address,
          port: service.port,
          category: Number.isFinite(ci) ? ci : 1,
          paired: sf === 0,
          configNumber: Number.isFinite(cNum) ? cNum : 1,
        });
      });
      browser.start();
      setTimeout(() => {
        try {
          browser.stop();
          bonjour?.destroy();
        } catch {
          // ignore
        }
        resolve(Array.from(found.values()));
      }, timeoutMs);
    } catch {
      try {
        bonjour?.destroy();
      } catch {
        // ignore
      }
      resolve([]);
    }
  });
}
