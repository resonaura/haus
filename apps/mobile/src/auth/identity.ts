/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/**
 * Whether the hub at an address says that it is of this home. A router gives the address of a hub
 * to somebody else sooner or later, and then neither the session belongs there nor does the answer
 * say anything about it. It is no proof against an attacker, who can claim to be any home.
 */
export async function isHubOfHome(
  send: typeof fetch,
  hubUrl: string,
  homeId: string,
): Promise<boolean> {
  const answer = await send(`${hubUrl}/api/auth/identity`);
  if (!answer.ok) return false;
  const body: unknown = await answer.json().catch(() => undefined);
  if (typeof body !== 'object' || body === null || !('hub' in body)) return false;
  const { hub } = body;
  return typeof hub === 'object' && hub !== null && 'homeId' in hub && hub.homeId === homeId;
}
