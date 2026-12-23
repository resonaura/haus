/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/** What somebody needs to come into a home once: where it is, which one, and the code of this time. */
export interface HomeInvitation {
  readonly hubUrl: string;
  readonly homeId: string;
  /** The challenge that a person who runs the home has opened for them. */
  readonly sessionId: string;
  readonly code: string;
}

const PREFIX = 'haus://join?';
/** The same link once the system has opened the app with it. */
const INSIDE = '/join?';
const TOKEN = /^[\w.:-]{1,128}$/;
const CODE = /^[A-Z0-9]{4,64}$/;

/** An address of a hub and nothing else: no name, no password, no page. */
function hubAddress(value: string | null): string | undefined {
  if (!value || value.length > 300) return undefined;
  try {
    const url = new URL(value);
    const plain =
      url.pathname === '/' && !url.username && !url.password && !url.search && !url.hash;
    return plain && /^https?:$/.test(url.protocol) ? url.origin : undefined;
  } catch {
    return undefined;
  }
}

/** The link that a phone opens when its camera reads the code on the screen. */
export function formatInvitation({ hubUrl, homeId, sessionId, code }: HomeInvitation): string {
  const link = `${PREFIX}${new URLSearchParams({ hub: hubUrl, home: homeId, session: sessionId, code })}`;
  if (!parseInvitation(link)) throw new Error('invalid_invitation');
  return link;
}

/** Reads such a link. Anything can write one, so what does not look like one is not one. */
export function parseInvitation(link: string): HomeInvitation | undefined {
  const start = [PREFIX, INSIDE].find((prefix) => link.startsWith(prefix));
  if (!start || link.length > 1_000) return undefined;
  const query = new URLSearchParams(link.slice(start.length));
  const hubUrl = hubAddress(query.get('hub'));
  const homeId = query.get('home') ?? '';
  const sessionId = query.get('session') ?? '';
  const code = query.get('code')?.toUpperCase() ?? '';
  if (!hubUrl || !TOKEN.test(homeId) || !TOKEN.test(sessionId) || !CODE.test(code))
    return undefined;
  return { hubUrl, homeId, sessionId, code };
}
