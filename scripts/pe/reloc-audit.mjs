/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

/**
 * Verifies that no PE32 `IMAGE_REL_BASED_HIGHLOW` relocation inside `.rdata`
 * points to `ImageBase + 0` (the MZ header).
 *
 * `lld-link /OPT:REF` can silently dead-strip COMDAT functions referenced only
 * through synthetic `LNK4217` `LocalImportChunk`s, leaving their `__imp_*`
 * pointers equal to `ImageBase` (`0x00400000`) and crashing at `00400004`.
 */
export function auditZeroedRdataRelocs(buf, errors) {
  if (buf.length < 0x40 || buf.readUInt16LE(0) !== 0x5a4d) return 0;
  const peOff = buf.readUInt32LE(0x3c);
  if (peOff + 24 > buf.length || buf.readUInt32LE(peOff) !== 0x00004550) return 0;
  const sectionCount = buf.readUInt16LE(peOff + 6);
  const optSize = buf.readUInt16LE(peOff + 20);
  const optOff = peOff + 24;
  if (buf.readUInt16LE(optOff) !== 0x010b) return 0; // PE32 only

  const imageBase = buf.readUInt32LE(optOff + 28);
  const numDirs = buf.readUInt32LE(optOff + 92);
  if (numDirs <= 5) return 0;
  const relocRva = buf.readUInt32LE(optOff + 96 + 5 * 8);
  const relocSize = buf.readUInt32LE(optOff + 96 + 5 * 8 + 4);
  if (!relocRva || !relocSize) return 0;

  const sections = [];
  const secOff = optOff + optSize;
  for (let i = 0; i < sectionCount; i++) {
    const o = secOff + i * 40;
    sections.push({
      name: buf
        .subarray(o, o + 8)
        .toString('ascii')
        .replace(/\0+$/, ''),
      va: buf.readUInt32LE(o + 12),
      rawSize: buf.readUInt32LE(o + 16),
      rawPtr: buf.readUInt32LE(o + 20),
    });
  }
  const rvaToSecOff = (rva) => {
    for (const s of sections) {
      if (rva >= s.va && rva < s.va + s.rawSize) {
        return { name: s.name, off: s.rawPtr + (rva - s.va) };
      }
    }
    return null;
  };

  const relocLoc = rvaToSecOff(relocRva);
  if (!relocLoc) return 0;
  const badVas = [];
  let pos = relocLoc.off;
  const end = Math.min(buf.length, relocLoc.off + relocSize);
  while (pos + 8 <= end) {
    const pageRva = buf.readUInt32LE(pos);
    const blkSize = buf.readUInt32LE(pos + 4);
    if (blkSize < 8 || pos + blkSize > end) break;
    for (let j = pos + 8; j + 2 <= pos + blkSize; j += 2) {
      const entry = buf.readUInt16LE(j);
      if (entry >> 12 !== 3) continue; // IMAGE_REL_BASED_HIGHLOW
      const loc = rvaToSecOff(pageRva + (entry & 0x0fff));
      if (loc && loc.name === '.rdata' && loc.off + 4 <= buf.length) {
        if (buf.readUInt32LE(loc.off) === imageBase) {
          badVas.push(`0x${(imageBase + pageRva + (entry & 0x0fff)).toString(16)}`);
        }
      }
    }
    pos += blkSize;
  }

  if (badVas.length > 0) {
    const sample = badVas.slice(0, 8).join(', ');
    errors.push(
      `[ZEROED .rdata RELOC] Found ${badVas.length} HIGHLOW pointer(s) equal to ImageBase (0x${imageBase.toString(16)}), e.g. ${sample} — likely lld-link LNK4217 + /OPT:REF dead-stripped __imp_ target.`,
    );
  }
  return badVas.length;
}
