/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import {
  embeddedAddress,
  embeddedRequest,
  provisionEmbedded,
  finishEmbeddedPairing,
  startEmbeddedPairing,
  resumeEmbedded,
  verifyEmbeddedIdentity,
  type EmbeddedChallenge,
} from '@haus/core/hub';
import type { ClientSessionCredentials } from '@haus/core/auth';
import type { OpenLiveSocket } from '@haus/client/session';

export type TransportFactory = (
  origin: string,
  pin: string,
) => { fetch: typeof fetch; open?: OpenLiveSocket };
export class EmbeddedSession {
  private challenge?: EmbeddedChallenge;
  private transport?: ReturnType<TransportFactory>;
  private generation = 0;
  constructor(
    private readonly create: TransportFactory | undefined,
    private readonly name = 'Haus Mobile',
  ) {}
  cancel() {
    this.challenge = undefined;
    this.generation++;
  }
  get active() {
    return this.transport;
  }
  clear() {
    this.cancel();
    this.transport = undefined;
  }

  async provision(url: string, ssid: string, password: string, pop: string) {
    const target = embeddedAddress(url);
    if (!this.create || !target) throw new Error('invalid_provisioning_target');
    const { origin, pin } = target;
    const request = embeddedRequest(this.create(origin, pin).fetch, origin);
    const hub = verifyEmbeddedIdentity(await request('/api/auth/identity'), origin, pin);
    return provisionEmbedded(request, hub, ssid, password, pop);
  }

  async pair(
    address: NonNullable<ReturnType<typeof embeddedAddress>>,
    code: string | undefined,
    now: number,
  ) {
    if (!this.create) throw new Error('embedded_pin_unavailable');
    const { origin, pin } = address;
    const generation = ++this.generation;
    const transport = this.create(origin, pin);
    const request = embeddedRequest(transport.fetch, origin);
    if (!code) {
      this.challenge = undefined;
      const hub = verifyEmbeddedIdentity(await request('/api/auth/identity'), origin, pin);
      const next = await startEmbeddedPairing(request, hub, this.name);
      if (generation !== this.generation) throw new Error('pairing_cancelled');
      this.challenge = next;
      throw new Error('pairing_code_required');
    }
    const challenge = this.challenge;
    this.challenge = undefined;
    if (!challenge || challenge.hubUrl !== origin || challenge.nanoPin !== pin)
      throw new Error('invalid_pairing_request');
    const session = await finishEmbeddedPairing(
      request,
      challenge,
      'mobile-' + challenge.sessionId,
      code.replace(/[\s-]/g, ''),
      now,
    );
    if (generation !== this.generation) {
      await request('/api/auth/logout', {}, session.sessionToken);
      throw new Error('pairing_cancelled');
    }
    this.transport = transport;
    return session;
  }

  async restore(current: ClientSessionCredentials, now: number) {
    if (!current.nanoPin || !this.create) throw new Error('embedded_pin_unavailable');
    const transport = this.create(current.hubUrl, current.nanoPin);
    this.transport = transport;
    return resumeEmbedded(embeddedRequest(transport.fetch, current.hubUrl), current, now);
  }
}
