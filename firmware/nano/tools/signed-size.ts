/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/**
 * Exact ESP-IDF Secure Boot V2 signed-image size guard and boundary calculator.
 *
 * Parses an ESP32/ESP32-S3 application binary header and segments, computes the exact
 * esptool `--secure-pad-v2` and `espsecure sign_data --version 2` transitions (including the
 * 64 KiB MMU page alignment, 8 B pad-segment header, 16 B checksum space, 32 B SHA-256 digest,
 * and 4 KiB signature sector), and fails closed if the final signed image exceeds the OTA slot.
 */

import { readFileSync } from 'node:fs';

export const MMU_PAGE_BYTES = 0x10000;
export const SEG_HEADER_BYTES = 8;
export const CHECKSUM_SPACE_BYTES = 16;
export const SHA256_DIGEST_BYTES = 32;
export const SIG_SECTOR_BYTES = 0x1000;
export const SBV2_FOOTER_BYTES = SEG_HEADER_BYTES + CHECKSUM_SPACE_BYTES + SHA256_DIGEST_BYTES; // 0x38 = 56 B

export type EvidenceLabel = 'unsigned' | 'test-signed' | 'production-signed';

export interface ImageReport {
  readonly fileBytes: number;
  readonly segmentCount: number;
  readonly contentEndBytes: number; // header + content segments (excludes trailing addr=0 pad segment)
  readonly padSegmentBytes: number; // trailing addr=0 padding segment payload length (0 if absent)
  readonly alignedUnsignedBytes: number; // after --secure-pad-v2 (64 KiB boundary)
  readonly signatureSectorBytes: number; // 0x1000 for Secure Boot V2
  readonly finalSignedBytes: number; // alignedUnsignedBytes rounded to 4 KiB + 0x1000
  readonly slotBytes: number;
  readonly remainingSlotBytes: number; // slotBytes - finalSignedBytes (negative if oversized)
  readonly maxContentGrowthBeforeJump: number; // bytes content can grow before jumping +64 KiB
  readonly nextTierSignedBytes: number;
  readonly nextTierFits: boolean;
  readonly prevTierBytes: number;
  readonly bytesAbovePrevTier: number; // 0 if already in or below prevTierBytes
  readonly fits: boolean;
  readonly evidence: EvidenceLabel;
}

/** Exact esptool `--secure-pad-v2` + `espsecure --version 2` size model from contentEndBytes. */
export function computeSignedBudget(
  contentEndBytes: number,
  slotBytes: number,
  evidence: EvidenceLabel = 'unsigned',
  fileBytes = 0,
  segmentCount = 0,
  padSegmentBytes = 0,
): ImageReport {
  if (contentEndBytes < 24 || slotBytes <= 0) {
    throw new Error(`Invalid image/slot size: content=${contentEndBytes}, slot=${slotBytes}`);
  }
  const padLen =
    (MMU_PAGE_BYTES -
      ((contentEndBytes + SEG_HEADER_BYTES) % MMU_PAGE_BYTES) -
      CHECKSUM_SPACE_BYTES -
      SHA256_DIGEST_BYTES +
      2 * MMU_PAGE_BYTES) %
    MMU_PAGE_BYTES;
  const alignedUnsignedBytes = contentEndBytes + SBV2_FOOTER_BYTES + padLen;
  if (alignedUnsignedBytes % MMU_PAGE_BYTES !== 0) {
    throw new Error(`Internal alignment error: ${alignedUnsignedBytes} not 64 KiB aligned`);
  }
  const sigAligned = Math.ceil(alignedUnsignedBytes / SIG_SECTOR_BYTES) * SIG_SECTOR_BYTES;
  const finalSignedBytes = sigAligned + SIG_SECTOR_BYTES;
  const remainingSlotBytes = slotBytes - finalSignedBytes;
  const tierCeiling = alignedUnsignedBytes - SBV2_FOOTER_BYTES;
  const maxContentGrowthBeforeJump = tierCeiling - contentEndBytes;
  const nextTierSignedBytes = alignedUnsignedBytes + MMU_PAGE_BYTES + SIG_SECTOR_BYTES;
  const prevTierBytes =
    alignedUnsignedBytes > MMU_PAGE_BYTES ? alignedUnsignedBytes - MMU_PAGE_BYTES : 0;
  const prevTierCeiling = prevTierBytes > SBV2_FOOTER_BYTES ? prevTierBytes - SBV2_FOOTER_BYTES : 0;
  const bytesAbovePrevTier = prevTierBytes > 0 ? Math.max(0, contentEndBytes - prevTierCeiling) : 0;
  return {
    fileBytes,
    segmentCount,
    contentEndBytes,
    padSegmentBytes,
    alignedUnsignedBytes,
    signatureSectorBytes: SIG_SECTOR_BYTES,
    finalSignedBytes,
    slotBytes,
    remainingSlotBytes,
    maxContentGrowthBeforeJump,
    nextTierSignedBytes,
    nextTierFits: nextTierSignedBytes <= slotBytes,
    prevTierBytes,
    bytesAbovePrevTier,
    fits: remainingSlotBytes >= 0,
    evidence,
  };
}

/** Parses an ESP32/S3 image binary and reports contentEndBytes vs any trailing SBv2 pad segment. */
export function inspectBinary(
  buf: Uint8Array,
  slotBytes: number,
  evidence: EvidenceLabel = 'unsigned',
): ImageReport {
  if (buf.length < 24 || buf[0] !== 0xe9) {
    throw new Error(
      `Not a valid ESP image (magic=0x${(buf[0] ?? 0).toString(16)}, len=${buf.length})`,
    );
  }
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const segCount = buf[1] ?? 0;
  let off = 24;
  let lastAddr = 0;
  let lastLen = 0;
  let prevEnd = off;
  for (let i = 0; i < segCount; i++) {
    if (off + SEG_HEADER_BYTES > buf.length) {
      throw new Error(`Truncated segment header ${i}/${segCount} at 0x${off.toString(16)}`);
    }
    const addr = view.getUint32(off, true);
    const len = view.getUint32(off + 4, true);
    if (off + SEG_HEADER_BYTES + len > buf.length) {
      throw new Error(
        `Truncated segment data ${i}/${segCount} at 0x${off.toString(16)} (len=${len})`,
      );
    }
    prevEnd = off;
    lastAddr = addr;
    lastLen = len;
    off += SEG_HEADER_BYTES + len;
  }
  // A trailing addr=0 segment on a 64 KiB-aligned image is the esptool `--secure-pad-v2` pad segment.
  const isTrailingPad =
    segCount > 0 &&
    lastAddr === 0 &&
    (buf.length % MMU_PAGE_BYTES === 0 || buf.length % MMU_PAGE_BYTES === SIG_SECTOR_BYTES);
  const contentEndBytes = isTrailingPad ? prevEnd : off;
  const padSegmentBytes = isTrailingPad ? lastLen : 0;
  return computeSignedBudget(
    contentEndBytes,
    slotBytes,
    evidence,
    buf.length,
    segCount,
    padSegmentBytes,
  );
}

function parseSlotFromCsv(csvPath: string, name = 'ota_0'): number {
  for (const line of readFileSync(csvPath, 'utf8').split('\n')) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const cols = t.split(',').map((s) => s.trim());
    if (cols[0] === name && cols[4]) {
      const s = cols[4].toUpperCase();
      if (s.endsWith('K')) return Number(s.slice(0, -1)) * 1024;
      if (s.endsWith('M')) return Number(s.slice(0, -1)) * 1024 * 1024;
      return s.startsWith('0X') ? Number.parseInt(s.slice(2), 16) : Number(s);
    }
  }
  throw new Error(`Partition '${name}' not found in ${csvPath}`);
}

function assertEq(actual: unknown, expected: unknown, msg: string): void {
  if (actual !== expected)
    throw new Error(`self-test FAILED (${msg}): got ${String(actual)}, want ${String(expected)}`);
}

function runSelfTest(): void {
  const slot = 0x180000;
  // Boundary 1: 0x160000 tier ceiling = 0x160000 - 0x38 = 0x15ffc8.
  const b16Below = computeSignedBudget(0x15ffc7, slot);
  assertEq(b16Below.alignedUnsignedBytes, 0x160000, '0x15ffc7 aligned');
  assertEq(b16Below.finalSignedBytes, 0x161000, '0x15ffc7 signed');
  assertEq(b16Below.maxContentGrowthBeforeJump, 1, '0x15ffc7 growth');
  assertEq(b16Below.fits, true, '0x15ffc7 fits');

  const b16At = computeSignedBudget(0x15ffc8, slot);
  assertEq(b16At.alignedUnsignedBytes, 0x160000, '0x15ffc8 aligned');
  assertEq(b16At.finalSignedBytes, 0x161000, '0x15ffc8 signed');
  assertEq(b16At.maxContentGrowthBeforeJump, 0, '0x15ffc8 growth');
  assertEq(b16At.remainingSlotBytes, 0x1f000, '0x15ffc8 remaining');

  const b16Over = computeSignedBudget(0x15ffc9, slot);
  assertEq(b16Over.alignedUnsignedBytes, 0x170000, '0x15ffc9 aligned');
  assertEq(b16Over.finalSignedBytes, 0x171000, '0x15ffc9 signed');
  assertEq(b16Over.bytesAbovePrevTier, 1, '0x15ffc9 above 0x160000');

  // Boundary 2: 0x170000 tier ceiling = 0x170000 - 0x38 = 0x16ffc8 (last fit in 0x180000 slot!).
  const b17At = computeSignedBudget(0x16ffc8, slot);
  assertEq(b17At.alignedUnsignedBytes, 0x170000, '0x16ffc8 aligned');
  assertEq(b17At.finalSignedBytes, 0x171000, '0x16ffc8 signed');
  assertEq(b17At.remainingSlotBytes, 0xf000, '0x16ffc8 remaining');
  assertEq(b17At.fits, true, '0x16ffc8 fits');
  assertEq(b17At.nextTierFits, false, '0x170000 next tier overflows');

  const b17Over = computeSignedBudget(0x16ffc9, slot);
  assertEq(b17Over.alignedUnsignedBytes, 0x180000, '0x16ffc9 aligned');
  assertEq(b17Over.finalSignedBytes, 0x181000, '0x16ffc9 signed');
  assertEq(b17Over.remainingSlotBytes, -0x1000, '0x16ffc9 remaining negative');
  assertEq(b17Over.fits, false, '0x16ffc9 rejected');

  // Boundary 3: pre-CSR-trim WROOM protected regression vector (contentEnd=0x169750).
  const wroom = computeSignedBudget(0x169750, slot);
  assertEq(wroom.alignedUnsignedBytes, 0x170000, 'wroom aligned');
  assertEq(wroom.finalSignedBytes, 0x171000, 'wroom signed');
  assertEq(wroom.remainingSlotBytes, 61440, 'wroom signed remaining');
  assertEq(wroom.maxContentGrowthBeforeJump, 26744, 'wroom growth before cliff');
  assertEq(wroom.bytesAbovePrevTier, 38792, 'wroom above 0x160000 tier');

  console.log(
    'signed-size self-test: PASS (0x160000/0x170000/0x180000 boundaries + WROOM geometry)',
  );
}

function main(args: readonly string[]): void {
  if (args.includes('--self-test')) {
    runSelfTest();
    return;
  }
  const flag = (name: string): string | undefined => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const binPath = flag('--bin');
  const partPath = flag('--partitions');
  const slotHex = flag('--slot-bytes');
  const evidenceRaw = flag('--evidence') ?? 'unsigned';
  if (
    evidenceRaw !== 'unsigned' &&
    evidenceRaw !== 'test-signed' &&
    evidenceRaw !== 'production-signed'
  ) {
    throw new Error(`Invalid --evidence '${evidenceRaw}'`);
  }
  if (!binPath || (!partPath && !slotHex)) {
    throw new Error(
      'Usage: signed-size.ts --self-test | --bin <app.bin> (--partitions <csv> | --slot-bytes <n>) [--evidence unsigned|test-signed|production-signed]',
    );
  }
  const slotBytes = slotHex ? Number(slotHex) : parseSlotFromCsv(partPath ?? '');
  const report = inspectBinary(readFileSync(binPath), slotBytes, evidenceRaw);
  const label = report.fits ? 'PASS' : 'FAIL';
  console.log(
    `${label} signed-size [${report.evidence}] file=${report.fileBytes}B content_end=${report.contentEndBytes}B ` +
      `pad=${report.padSegmentBytes}B footer=${SBV2_FOOTER_BYTES}B(hdr=${SEG_HEADER_BYTES}+cksum=${CHECKSUM_SPACE_BYTES}+sha256=${SHA256_DIGEST_BYTES}) ` +
      `aligned=${report.alignedUnsignedBytes}B sig=${report.signatureSectorBytes}B ` +
      `final_signed=${report.finalSignedBytes}B slot=${report.slotBytes}B remaining=${report.remainingSlotBytes}B ` +
      `max_growth_before_jump=${report.maxContentGrowthBeforeJump}B above_prev_tier=${report.bytesAbovePrevTier}B`,
  );
  if (!report.fits) {
    console.error(
      `SIGNED OTA OVERFLOW: final signed image ${report.finalSignedBytes} B exceeds slot ${report.slotBytes} B by ${-report.remainingSlotBytes} B`,
    );
    process.exit(1);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) main(process.argv.slice(2));
