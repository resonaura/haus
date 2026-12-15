/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/**
 * Build every C ABI unit of the native core (`src/<unit>/<unit>.cpp`) with the embedded C++23
 * profile into one static archive, so C fixtures and soak runs link the whole core without
 * naming units. The units need nothing from the C++ runtime, so a C linker is enough.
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

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const cxx = process.env.CXX ?? 'c++';
const ar = process.env.AR ?? 'ar';

const args = process.argv.slice(2);
const archive = args.find((arg) => !arg.startsWith('-'));
if (archive === undefined) {
  console.error('usage: node packages/native/tools/lib.ts <archive.a> [--sanitize] [-D...]');
  process.exit(2);
}
const defines = args.filter((arg) => arg.startsWith('-D'));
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

function run(command: string, argv: readonly string[]): void {
  const result = spawnSync(command, argv, { stdio: 'inherit' });
  if (result.status !== 0) {
    console.error(`lib: ${command} ${argv.join(' ')} failed (${result.status ?? result.signal})`);
    process.exit(1);
  }
}

const work = mkdtempSync(join(tmpdir(), 'haus-native-lib-'));
try {
  const objects = units().map((unit) => {
    const object = join(work, `${unit}.o`);
    run(cxx, [
      '-std=c++23',
      '-fno-exceptions',
      '-fno-rtti',
      '-O2',
      '-Wall',
      '-Wextra',
      '-Werror',
      ...sanitizers,
      ...defines,
      `-I${join(root, 'include')}`,
      `-I${join(root, 'generated')}`,
      '-c',
      join(root, 'src', unit, `${unit}.cpp`),
      '-o',
      object,
    ]);
    return object;
  });
  const out = resolve(archive);
  mkdirSync(dirname(out), { recursive: true });
  rmSync(out, { force: true });
  run(ar, ['rcs', out, ...objects]);
  console.log(`${out}: ${objects.length} native units (${units().join(', ')})`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
