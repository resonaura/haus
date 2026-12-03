/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import ciao, { type CiaoService, type Responder } from '@homebridge/ciao';
import type { MdnsServicePublisher, MdnsServiceRecord } from '@haus/media';

/**
 * Publishes active Haus Hub media receiver advertisements over mDNS/DNS-SD (`@homebridge/ciao`),
 * supporting dynamic friendly-name renames and clean unadvertisement on stop or cluster failover.
 * Remains inert in unit tests (`VITEST` / `NODE_ENV=test`) unless `forceRealMdns: true` is passed.
 */
export class CiaoMdnsPublisher implements MdnsServicePublisher {
  private responder?: Responder;
  private published: CiaoService[] = [];

  constructor(private readonly options?: { readonly forceRealMdns?: boolean }) {}

  private isDisabled(): boolean {
    if (this.options?.forceRealMdns) return false;
    return Boolean(process.env.VITEST || process.env.NODE_ENV === 'test');
  }

  async publishServices(records: readonly MdnsServiceRecord[]): Promise<void> {
    if (this.isDisabled()) return;
    await this.unpublishServicesOnly();
    if (records.length === 0) return;

    if (!this.responder) {
      this.responder = ciao.getResponder();
    }

    const next: CiaoService[] = [];
    for (const rec of records) {
      try {
        const service = this.responder.createService({
          name: rec.name,
          type: rec.type,
          port: rec.port,
          ...(rec.txt ? { txt: { ...rec.txt } } : {}),
        });
        await service.advertise();
        next.push(service);
      } catch {
        // Skip duplicate name/interface collision cleanly without failing receiver startup
      }
    }
    this.published = next;
  }

  private async unpublishServicesOnly(): Promise<void> {
    const prev = this.published;
    this.published = [];
    await Promise.all(prev.map((svc) => svc.end().catch(() => undefined)));
  }

  async unpublishAll(): Promise<void> {
    await this.unpublishServicesOnly();
    if (this.responder) {
      const resp = this.responder;
      this.responder = undefined;
      await resp.shutdown().catch(() => undefined);
    }
  }
}
