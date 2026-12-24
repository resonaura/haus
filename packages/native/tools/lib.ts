/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/**
 * Build every C ABI unit of the native core (`src/<unit>/<unit>.cpp`) and the host's platform
 * adapters (`platform/posix/*.cpp`, and `platform/openssl/*.cpp` for cryptography) with the
 * embedded C++23 profile into one static archive, so C fixtures and soak runs link the whole
 * core without naming units. The units need nothing from the C++ runtime, so a C linker is
 * enough; a consumer that calls a unit using cryptography (Tuya LAN) also links `-lcrypto`.
 *
 *   node packages/native/tools/lib.ts <archive.a> [--sanitize] [-D...]
 *
 * `--sanitize` adds ASan/UBSan (link with the same flags); extra `-D` options set capacities.
 */

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { libcrypto } from './crypto.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const cc = process.env.CC ?? 'cc';
const cxx = process.env.CXX ?? 'c++';
const ar = process.env.AR ?? 'ar';

const args = process.argv.slice(2);
const archive = args.find((arg) => !arg.startsWith('-'));
if (archive === undefined) {
  console.error('usage: node packages/native/tools/lib.ts <archive.a> [--sanitize] [-D...]');
  process.exit(2);
}
// The drivers of an image are chosen per board. The whole core has all of them.
const defines = ['-DHAUS_DRV_ALL', ...args.filter((arg) => arg.startsWith('-D'))];
const unknown = args.filter(
  (arg) => arg.startsWith('-') && arg !== '--sanitize' && !arg.startsWith('-D'),
);
if (unknown.length > 0) {
  console.error(`lib: unknown option ${unknown.join(' ')}`);
  process.exit(2);
}
const sanitizers = args.includes('--sanitize')
  ? ['-fsanitize=address,undefined', '-fno-sanitize-recover=undefined', '-fno-omit-frame-pointer']
  : [];

/** Units in a stable order: every `src/<unit>/` holding `<unit>.cpp`. */
function units(): string[] {
  return readdirSync(join(root, 'src'), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .filter((unit) => existsSync(join(root, 'src', unit, `${unit}.cpp`)))
    .sort();
}

/** Platform adapters of this host: BSD sockets, OpenSSL cryptography (no Windows adapter yet). */
function adapters(): string[] {
  if (process.platform === 'win32') return [];
  return ['posix', 'openssl'].flatMap((dir) =>
    readdirSync(join(root, 'platform', dir))
      .filter((file) => file.endsWith('.cpp'))
      .sort()
      .map((file) => join('platform', dir, file)),
  );
}

/** The C sources that belong to a unit: the post-quantum code comes from C headers. */
const C_SOURCES = ['pq_mldsa.c', 'pq_mlkem.c'].map((file) => join('src', 'pq', file));
const vendored = ['vendor', 'vendor/pqca'].flatMap((dir) => ['-isystem', join(root, dir)]);

/** Flags a source needs beyond the profile: the headers of a library that it wraps. */
function extra(source: string): readonly string[] {
  if (source.startsWith(join('src', 'pq'))) return vendored;
  return source.startsWith(join('platform', 'openssl')) ? libcrypto().cflags : [];
}

function run(command: string, argv: readonly string[]): void {
  const result = spawnSync(command, argv, { stdio: 'inherit' });
  if (result.status !== 0) {
    console.error(`lib: ${command} ${argv.join(' ')} failed (${result.status ?? result.signal})`);
    process.exit(1);
  }
}

const work = mkdtempSync(join(tmpdir(), 'haus-native-lib-'));
try {
  const sources = [
    ...units().map((unit) => join('src', unit, `${unit}.cpp`)),
    ...C_SOURCES,
    ...adapters(),
  ];
  const objects = sources.map((source) => {
    const object = join(work, `${source.replaceAll(/[\\/]/g, '-')}.o`);
    const c = source.endsWith('.c');
    run(c ? cc : cxx, [
      ...(c ? ['-std=c99'] : ['-std=c++23', '-fno-exceptions', '-fno-rtti']),
      '-O2',
      '-Wall',
      '-Wextra',
      '-Werror',
      ...sanitizers,
      ...defines,
      ...extra(source),
      `-I${join(root, 'include')}`,
      `-I${join(root, 'generated')}`,
      '-c',
      join(root, source),
      '-o',
      object,
    ]);
    return object;
  });
  const out = resolve(archive);
  mkdirSync(dirname(out), { recursive: true });
  rmSync(out, { force: true });
  run(ar, ['rcs', out, ...objects]);
  console.log(
    `${out}: ${units().length} native units (${units().join(', ')}) and ${adapters().length} platform adapter${adapters().length === 1 ? '' : 's'}`,
  );
} finally {
  rmSync(work, { recursive: true, force: true });
}
