/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { HttpFetch } from '@haus/ipc/http';
import { randomUUID } from 'node:crypto';
import type { HubTransportTrust } from '@haus/core/protocol';
import type { DesktopHubSessionManager } from '../../hub-session.js';
import { postHubJson } from '../transport.js';
import { isGrant, isRecord } from '../types.js';

export const HUB_PAIRING_REQUIRED = 'pairing_code_required';

export class HubPairingClient {
  private pending?: {
    requestUrl: string;
    url: string;
    sessionId: string;
    hubId: string;
    homeId: string;
    name?: string;
    transportTrust?: HubTransportTrust;
  };
  private generation = 0;

  constructor(
    private readonly manager: Pick<DesktopHubSessionManager, 'onboard' | 'preparePairing'>,
    private readonly fetchFn: HttpFetch,
  ) {}

  async begin(
    url: string,
  ): Promise<{ firstOnboarding: boolean; challengeCode?: string; name?: string }> {
    this.cancel();
    const generation = this.generation;
    const base = url.replace(/\/+$/, '');
    const route = await this.manager.preparePairing(base);
    if (generation !== this.generation) throw new Error('Pairing was superseded. Start again.');
    const offer = await postHubJson(this.fetchFn, `${route.baseUrl}/api/auth/challenge`, {});
    if (generation !== this.generation) throw new Error('Pairing was superseded. Start again.');
    if (!isRecord(offer) || typeof offer.sessionId !== 'string' || !offer.sessionId)
      throw new Error('The Hub could not start pairing.');

    this.pending = {
      requestUrl: base,
      url: route.baseUrl,
      sessionId: offer.sessionId,
      hubId: route.hubId,
      homeId: route.homeId,
      name: route.hubName,
      ...(route.transportTrust ? { transportTrust: route.transportTrust } : {}),
    };
    const firstOnboarding = offer.firstOnboarding === true;
    return {
      firstOnboarding,
      challengeCode:
        firstOnboarding && typeof offer.challengeCode === 'string'
          ? offer.challengeCode
          : undefined,
      name: route.hubName,
    };
  }

  async connect(url: string, code?: string): Promise<string | undefined> {
    const base = url.replace(/\/+$/, '');
    let effectiveCode = code?.replace(/[\s-]+/g, '').toUpperCase();
    if (!effectiveCode) {
      const offer = await this.begin(base);
      effectiveCode = offer.challengeCode?.replace(/[\s-]+/g, '').toUpperCase();
      if (!effectiveCode) throw new Error(HUB_PAIRING_REQUIRED);
    }

    const pending = this.pending;
    if (!pending || pending.requestUrl !== base) throw new Error('Start pairing again.');
    this.pending = undefined;
    const generation = this.generation;
    const client = {
      clientId: `desktop-${randomUUID()}`,
      clientName: 'Haus Desktop',
      role: 'admin',
    };
    const confirmed = await postHubJson(this.fetchFn, `${pending.url}/api/auth/confirm`, {
      sessionId: pending.sessionId,
      challengeCode: effectiveCode,
      expectedHomeId: pending.homeId,
      client,
    });
    if (generation !== this.generation) throw new Error('Pairing was superseded. Start again.');
    const grant = isRecord(confirmed) ? confirmed.grant : undefined;
    if (!isGrant(grant)) throw new Error('The pairing code was not accepted.');
    if (
      grant.hubId !== pending.hubId ||
      grant.homeId !== pending.homeId ||
      grant.clientId !== client.clientId
    )
      throw new Error('The Hub identity changed during pairing. Start again.');
    await this.manager.onboard(pending.url, grant, undefined, pending.transportTrust);
    return pending.name;
  }

  cancel(): void {
    this.pending = undefined;
    this.generation++;
  }
}
