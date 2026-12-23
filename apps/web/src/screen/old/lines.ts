/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/**
 * Where the lines of a box end when only the space between the parts counts. A margin after the last
 * part of a line would push it into the next one.
 */
export function lineEnds(widths: readonly number[], room: number, across: number): number[] {
  const ends: number[] = [];
  let used = 0;
  widths.forEach((width, index) => {
    if (index > 0 && used + across + width > room + 0.5) {
      ends.push(index - 1);
      used = width;
    } else used += (index > 0 ? across : 0) + width;
  });
  if (widths.length) ends.push(widths.length - 1);
  return ends;
}
