/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/**
 * Refuses a main image that prints or parses floating-point text: targets/nano-main/libc.cpp
 * leaves newlib's float formatting out, so `%f` would fail at run time. Reads every C string in
 * the data of the ELF file, including those of the closed Wi-Fi libraries.
 *
 * Usage: node firmware/nano/tools/floats.ts <image.elf>
 */

import { readFileSync } from 'node:fs';
import { basename } from 'node:path';

/** Float formats that are linked but never reached, each with its reason. */
const allowed = new Set([
  // cJSON uses these only for a number that is no integer; its one user here, wifi_provisioning,
  // writes two integers (`sec_ver`, `sec_patch_ver`), which take `%d`.
  '%1.15g',
  '%1.17g',
  '%lg',
  // ESP-Hosted on the P4 prints the SDIO card at log level DEBUG; the level is fixed at WARN.
  'Speed: %.2f %s (limit: %.2f %s)%s\n',
]);

const conversion = /%[-+ #0']*(?:\d+|\*)?(?:\.(?:\d+|\*)?)?[lL]?[aAeEfFgG]/;

/** The loaded sections of a little-endian ELF32 file that hold data and no code. */
export function dataSections(elf: Buffer): Buffer[] {
  if (elf.readUInt32BE(0) !== 0x7f454c46 || elf[4] !== 1 || elf[5] !== 1)
    throw new Error('Not a little-endian ELF32 file');
  const table = elf.readUInt32LE(32);
  const size = elf.readUInt16LE(46);
  const sections: Buffer[] = [];
  for (let i = 0; i < elf.readUInt16LE(48); i++) {
    const at = table + i * size;
    const flags = elf.readUInt32LE(at + 8);
    // SHT_PROGBITS, SHF_ALLOC and not SHF_EXECINSTR.
    if (elf.readUInt32LE(at + 4) !== 1 || (flags & 2) === 0 || (flags & 4) !== 0) continue;
    const start = elf.readUInt32LE(at + 16);
    sections.push(elf.subarray(start, start + elf.readUInt32LE(at + 20)));
  }
  if (!sections.length) throw new Error('No data sections');
  return sections;
}

/** The strings of a data section that hold a float conversion and are not in the list above. */
export function floatFormats(data: Buffer): string[] {
  const found = new Set<string>();
  // Escape characters are the colours of a log line.
  for (const text of data.toString('latin1').replaceAll('\x1b', '').split('\0')) {
    if (!/^[\t\n\r -~]+$/.test(text) || allowed.has(text)) continue;
    // Binary tables hold short printable runs by chance ("H%A?").
    if (text.length < 6 && !text.startsWith('%')) continue;
    // A doubled percent sign prints one and converts nothing.
    if (conversion.test(text.replaceAll('%%', ''))) found.add(text);
  }
  return [...found];
}

function main() {
  const image = process.argv[2];
  if (!image) throw new Error('usage: floats.ts <image.elf>');
  const formats = dataSections(readFileSync(image)).flatMap(floatFormats);
  if (formats.length)
    throw new Error(
      `${basename(image)} formats floats, which it does not link: ${JSON.stringify(formats)}`,
    );
  console.log(`floats: ${basename(image)} asks for no floating-point text`);
}

if (import.meta.url === `file://${process.argv[1]}`) main();
