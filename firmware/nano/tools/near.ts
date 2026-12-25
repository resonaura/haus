/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/**
 * Refuses a main image whose IRAM code uses the jumps of targets/near, which are in flash: that
 * code also runs while the flash cache is off, and would crash there. Also refuses one where a
 * jump itself is not in flash or none is linked, which means the redirection no longer works.
 *
 * Usage: node firmware/nano/tools/near.ts <image.elf> <objdump>
 */

import { execFileSync } from 'node:child_process';
import { basename } from 'node:path';

const prefix = 'haus_near_';

/** The lines of a disassembly that name a jump, other than the jumps' own labels. */
export function uses(disassembly: string): string[] {
  return disassembly
    .split('\n')
    .filter((line) => line.includes(prefix) && !/^[0-9a-f]+ <[^>]+>:$/.test(line));
}

/** Names of the jumps in a symbol table of objdump, by the section that holds them. */
export function jumps(symbols: string): Map<string, string[]> {
  const found = new Map<string, string[]>();
  for (const line of symbols.split('\n')) {
    const match = /^[0-9a-f]+ .{7} (\S+)\s+[0-9a-f]+ (haus_near_\S+)$/.exec(line);
    if (match) found.set(match[1], [...(found.get(match[1]) ?? []), match[2]]);
  }
  return found;
}

function main() {
  const [image, objdump] = process.argv.slice(2);
  if (!image || !objdump) throw new Error('usage: near.ts <image.elf> <objdump>');
  const run = (...args: string[]) =>
    execFileSync(objdump, [...args, image], { encoding: 'utf8', maxBuffer: 1 << 28 });

  const found = jumps(run('-t'));
  const names = found.get('.flash.text') ?? [];
  if (!names.length || found.size !== 1)
    throw new Error(`${basename(image)}: jumps in ${[...found.keys()].join(', ') || 'no section'}`);

  const sections = [...run('-h').matchAll(/^\s*\d+ (\S+) .*\n.*\bCODE\b/gm)]
    .map((match) => match[1])
    .filter((name) => name !== '.flash.text');
  if (!sections.some((name) => name.startsWith('.iram')))
    throw new Error(`${basename(image)}: no IRAM code found in ${sections.join(', ')}`);
  const wrong = uses(run('-d', ...sections.map((name) => `--section=${name}`)));
  if (wrong.length)
    throw new Error(`${basename(image)}: IRAM code calls into flash:\n${wrong.join('\n')}`);
  console.log(`near: ${names.length} jumps in flash, none used by ${sections.join(' ')}`);
}

if (import.meta.url === `file://${process.argv[1]}`) main();
