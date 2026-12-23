/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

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
