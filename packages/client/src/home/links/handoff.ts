/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/**
 * Going on with something on another device, from a TV or a watch to a phone. What travels is the
 * place, the thing and until when, and never a command or anything secret. The person decides
 * again on the phone, where the hub checks the rights of that phone. The device that asked sees
 * the outcome as everybody does, by the state of the home.
 */

import type { HomeRoute } from '@haus/ui/components';
import type { DeviceIntent } from '@haus/ha/view/home/actions';
import { formatHomeLink, parseHomeLink } from './address.js';

const LIFETIME_MS = 5 * 60_000;
const ENTITY = /^[a-z_]{1,64}\.[a-z0-9_]{1,128}$/;
const WISHES = new Set<DeviceIntent>(['open', 'unlock', 'position']);

export interface Handoff {
  readonly route: HomeRoute;
  /** The device to open there. */
  readonly device: string;
  /** What the person was about to do, to be offered and not to be done. */
  readonly wish?: DeviceIntent;
  /** The home it is about, as both devices know it. A hub that does not say who it is has none. */
  readonly home?: string;
  readonly expiresAt: number;
}

export function createHandoff(
  handoff: Omit<Handoff, 'expiresAt'>,
  now: number = Date.now(),
): Handoff {
  return { ...handoff, expiresAt: now + LIFETIME_MS };
}

/** A name for a home that says nothing about it: links are photographed and end up in histories. */
export function homeMark(identity: string): string;
export function homeMark(identity: string | undefined): string | undefined;
export function homeMark(identity: string | undefined): string | undefined {
  if (!identity) return undefined;
  let hash = 0x811c9dc5;
  for (let index = 0; index < identity.length; index++)
    hash = Math.imul(hash ^ identity.charCodeAt(index), 0x01000193) >>> 0;
  return hash.toString(36);
}

export function formatHandoff(handoff: Handoff): string {
  const query = new URLSearchParams({
    device: handoff.device,
    until: Math.floor(handoff.expiresAt / 1000).toString(36),
    ...(handoff.home ? { home: handoff.home } : {}),
    ...(handoff.wish ? { wish: handoff.wish } : {}),
  });
  return `haus:/${formatHomeLink(handoff.route)}?${query}`;
}

export type HandoffResult =
  | { readonly status: 'ready'; readonly handoff: Handoff }
  | { readonly status: 'expired' | 'other-home'; readonly route: HomeRoute };

/** Reads a link from another device. An ordinary link to a page is not one, and gives nothing. */
export function parseHandoff(
  link: string,
  home: string | undefined,
  now: number = Date.now(),
): HandoffResult | undefined {
  const route = parseHomeLink(link);
  const query = new URLSearchParams(/\?([^#]*)/.exec(link)?.[1] ?? '');
  const [device, mark, until] = [query.get('device'), query.get('home'), query.get('until')];
  if (!route || !device || !until || !ENTITY.test(device)) return undefined;
  if (mark && home && mark !== home) return { status: 'other-home', route };
  const expiresAt = Number.parseInt(until, 36) * 1000;
  // One from far ahead was not made by us, or by a clock that is wrong.
  if (!(expiresAt > now) || expiresAt > now + 2 * LIFETIME_MS) return { status: 'expired', route };
  const wish = query.get('wish') as DeviceIntent | null;
  return {
    status: 'ready',
    handoff: {
      route,
      device,
      expiresAt,
      ...(mark ? { home: mark } : {}),
      ...(wish && WISHES.has(wish) ? { wish } : {}),
    },
  };
}

/** What a person who followed such a link has to know, when it does not simply work. */
export function handoffNotice(result: HandoffResult | undefined): string | undefined {
  if (result?.status === 'expired') return 'This code is no longer valid. Make a new one there.';
  if (result?.status === 'other-home') return 'This code is from another home. Switch to it first.';
  return undefined;
}
