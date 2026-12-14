/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { target } from '../boards/profiles.ts';
import { cache, python, root } from './sdk.ts';

// Per-image SBOM generator & binary-blob redistribution auditor for Haus Nano & Mini.
// Parses actual linked ELF/MAP archives rather than guessing from SDK root licenses.

const PROPRIETARY_ESPRESSIF_BLOBS = new Set([
  'libnet80211.a',
  'libpp.a',
  'libphy.a',
  'libcoexist.a',
  'libbtbb.a',
  'libbtdm_app.a',
  'libespnow.a',
  'libmesh.a',
  'librtc.a',
  'libsmartconfig.a',
  'libwapi.a',
  'libcore.a',
]);

const KNOWN_OPEN_ARCHIVE_LICENSES: Readonly<Record<string, string>> = {
  'libmain.a': 'GPL-3.0-or-later (Haus authored)',
  'liblwip.a': 'BSD-3-Clause',
  'libfreertos.a': 'MIT',
  'libmbedcrypto.a': 'Apache-2.0 OR GPL-2.0-or-later',
  'libmbedtls.a': 'Apache-2.0 OR GPL-2.0-or-later',
  'libmbedx509.a': 'Apache-2.0 OR GPL-2.0-or-later',
  'libwpa_supplicant.a': 'BSD-3-Clause',
  'libc_nano.a': 'Newlib (BSD/MIT/LGPL-exempt runtime)',
  'libgcc.a': 'GPL-3.0-with-GCC-exception',
  'libopenthread.a': 'BSD-3-Clause',
  'libeh_proto_v2.a': 'Apache-2.0 (ESP-Hosted)',
  'libeh_host_feat_wifi.a': 'Apache-2.0 (ESP-Hosted)',
};

export interface SbomArchiveEntry {
  readonly archive: string;
  readonly ramTotalBytes: number;
  readonly flashTotalBytes: number;
  readonly binaryBlob: boolean;
  readonly licenseNotice: string;
  readonly redistributionGate: 'OK' | 'LICENSE_REVIEW_REQUIRED';
}

export interface ImageSbom {
  readonly schema: 'haus.embedded.sbom.v1';
  readonly generatedAt: string;
  readonly target: string;
  readonly chip: string;
  readonly binBytes: number;
  readonly binSha256: string;
  readonly dirtyTree: boolean;
  readonly archivesCount: number;
  readonly proprietaryBlobCount: number;
  readonly proprietaryBlobs: readonly string[];
  readonly archives: readonly SbomArchiveEntry[];
  readonly gplv3Section6Note: string;
}

function classifyArchive(archive: string): {
  binaryBlob: boolean;
  licenseNotice: string;
  redistributionGate: 'OK' | 'LICENSE_REVIEW_REQUIRED';
} {
  if (PROPRIETARY_ESPRESSIF_BLOBS.has(archive)) {
    return {
      binaryBlob: true,
      licenseNotice:
        'Espressif proprietary binary radio/PHY library (esp_wifi / esp_phy / esp_coex)',
      redistributionGate: 'LICENSE_REVIEW_REQUIRED',
    };
  }
  const known = KNOWN_OPEN_ARCHIVE_LICENSES[archive];
  if (known) {
    return { binaryBlob: false, licenseNotice: known, redistributionGate: 'OK' };
  }
  if (archive.startsWith('libeh_')) {
    return {
      binaryBlob: false,
      licenseNotice: 'Apache-2.0 (ESP-Hosted)',
      redistributionGate: 'OK',
    };
  }
  return {
    binaryBlob: false,
    licenseNotice: 'Apache-2.0 (ESP-IDF component; verify per-file notices before distribution)',
    redistributionGate: 'OK',
  };
}

function parseArchiveLines(text: string): SbomArchiveEntry[] {
  const entries: SbomArchiveEntry[] = [];
  let inTable = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith('Archive File')) {
      inTable = true;
      continue;
    }
    if (!inTable || !line || !line.includes('.a ')) continue;
    const cols = line.split(/\s+/);
    const archive = cols[0];
    if (!archive || !archive.endsWith('.a') || cols.length < 6) continue;
    const nums = cols
      .slice(1)
      .map((c) => Number(c))
      .filter((n) => Number.isFinite(n));
    const flashTotalBytes = nums.at(-1) ?? 0;
    const ramTotalBytes = nums.length >= 6 ? (nums[nums.length - 6] ?? 0) : 0;
    const info = classifyArchive(archive);
    entries.push({
      archive,
      ramTotalBytes,
      flashTotalBytes,
      ...info,
    });
  }
  return entries;
}

export function generateImageSbom(name: string): ImageSbom {
  const model = target(name);
  const dir = join(cache, 'nano-' + name);
  const buildJson = JSON.parse(readFileSync(join(dir, 'build.json'), 'utf8')) as {
    size: number;
    dirty: boolean;
    files: Record<string, string>;
  };
  const mapPath = join(dir, 'build', `nano-${model.role}.map`);
  const output = execFileSync(python, ['-m', 'esp_idf_size', '--archives', mapPath], {
    cwd: root,
    encoding: 'utf8',
  });
  const archives = parseArchiveLines(output);
  const blobs = archives.filter((a) => a.binaryBlob).map((a) => a.archive);
  const binRel = `build/nano-${model.role}.bin`;
  const sbom: ImageSbom = {
    schema: 'haus.embedded.sbom.v1',
    generatedAt: new Date().toISOString(),
    target: name,
    chip: model.chip,
    binBytes: buildJson.size,
    binSha256: buildJson.files[binRel] ?? 'unknown',
    dirtyTree: buildJson.dirty,
    archivesCount: archives.length,
    proprietaryBlobCount: blobs.length,
    proprietaryBlobs: blobs,
    archives,
    gplv3Section6Note:
      'LICENSE_REVIEW_REQUIRED before commercial distribution: verify GPLv3 §6 installation information and Espressif binary PHY/Wi-Fi redistribution terms.',
  };
  writeFileSync(join(dir, 'sbom.json'), JSON.stringify(sbom, null, 2));
  return sbom;
}

function main() {
  const budgets = JSON.parse(readFileSync(join(root, 'firmware/nano/budgets.json'), 'utf8')) as {
    targets: Record<string, unknown>;
  };
  const requested = process.argv.slice(2);
  const names = requested.length > 0 ? requested : Object.keys(budgets.targets);
  let generated = 0;
  for (const name of names) {
    if (!existsSync(join(cache, 'nano-' + name, 'build.json'))) continue;
    const sbom = generateImageSbom(name);
    generated++;
    console.log(
      `SBOM ${name.padEnd(16)} archives=${String(sbom.archivesCount).padStart(2)} blobs=${sbom.proprietaryBlobCount} [${sbom.proprietaryBlobs.join(', ') || 'none'}]`,
    );
  }
  if (generated === 0) throw new Error('No built firmware images found for SBOM generation');
  console.log(`Generated ${generated} per-image SBOM file(s).`);
}

if (import.meta.url === `file://${process.argv[1]}`) main();
