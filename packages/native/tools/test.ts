/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/**
 * Build and run the native host tests with the platform compiler under sanitizers.
 * `CC`/`CXX` select the compilers; `HAUS_NATIVE_SANITIZE=0` disables sanitizers where the
 * toolchain lacks them (the result is then reported as such, not as sanitizer-verified). Names
 * given as arguments run only those cases: `node packages/native/tools/test.ts tuya crypto`.
 */

import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildCases, type Unit } from './cases.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const cc = process.env.CC ?? 'cc';
const cxx = process.env.CXX ?? 'c++';
const sanitize = process.env.HAUS_NATIVE_SANITIZE !== '0';
const threadSanitizer = process.env.HAUS_NATIVE_SANITIZE === 'thread';
const sanitizers = threadSanitizer
  ? ['-fsanitize=thread', '-fno-omit-frame-pointer']
  : sanitize
    ? ['-fsanitize=address,undefined', '-fno-sanitize-recover=undefined', '-fno-omit-frame-pointer']
    : [];
const includes = [`-I${join(root, 'include')}`, `-I${join(root, 'generated')}`];
const warnings = ['-Wall', '-Wextra', '-Werror', '-pedantic'];
const cases = buildCases(root, cc, cxx);

function calls(object: string): Set<string> {
  const listed = spawnSync('nm', ['-u', object], { encoding: 'utf8' });
  if (listed.status !== 0) return new Set();
  const prefix = process.platform === 'darwin' ? /^_/ : /^/;
  return new Set(
    listed.stdout
      .split('\n')
      .map((line) => line.trim().split(/\s+/).at(-1) ?? '')
      .filter((name) => name.length > 0)
      .map((name) => name.replace(prefix, '')),
  );
}

function callsAsExpected(object: string, expected: NonNullable<Unit['calls']>): boolean {
  const found = calls(object);
  const missing = expected.needs.filter((name) => !found.has(name));
  const forbidden = expected.avoids.filter((name) => found.has(name));
  if (missing.length > 0) console.error(`${object}: does not call ${missing.join(', ')}`);
  if (forbidden.length > 0) console.error(`${object}: calls ${forbidden.join(', ')}`);
  return missing.length === 0 && forbidden.length === 0;
}

const names = process.argv.slice(2);
const unknownNames = names.filter((name) => !cases.some((test) => test.name === name));
if (unknownNames.length > 0) {
  console.error(`test: no case named ${unknownNames.join(', ')}`);
  process.exit(2);
}
const selected = names.length > 0 ? cases.filter((test) => names.includes(test.name)) : cases;

const out = mkdtempSync(join(tmpdir(), 'haus-native-'));
let failed = 0;
try {
  for (const test of selected) {
    const binary = join(out, test.name);
    const objects: string[] = [];
    let unitsBuilt = true;
    for (const [index, unit] of (test.units ?? []).entries()) {
      const object = join(out, `${test.name}-${index}.o`);
      const compiled = spawnSync(
        unit.compiler,
        [
          ...unit.flags,
          ...warnings,
          ...sanitizers,
          ...includes,
          '-c',
          join(root, unit.source),
          '-o',
          object,
        ],
        { stdio: 'inherit' },
      );
      if (compiled.status !== 0) unitsBuilt = false;
      else if (unit.calls !== undefined && !callsAsExpected(object, unit.calls)) unitsBuilt = false;
      objects.push(object);
    }
    if (!unitsBuilt) {
      console.error(`${test.name}: build FAILED`);
      failed += 1;
      continue;
    }
    const build = spawnSync(
      test.compiler,
      [
        ...test.flags,
        ...warnings,
        ...sanitizers,
        ...includes,
        ...test.sources.map((s) => join(root, s)),
        ...(objects.length > 0 ? ['-x', 'none', ...objects] : []),
        ...(test.libs ?? []),
        '-o',
        binary,
      ],
      { stdio: 'inherit' },
    );
    if (build.status !== 0) {
      console.error(`${test.name}: build FAILED`);
      failed += 1;
      continue;
    }
    const run = spawnSync(binary, [], { stdio: 'inherit' });
    if (run.status !== 0) {
      console.error(`${test.name}: run FAILED (${run.status ?? run.signal})`);
      failed += 1;
    }
  }
} finally {
  rmSync(out, { recursive: true, force: true });
}
console.log(
  `${selected.length - failed}/${selected.length} native host tests passed${threadSanitizer ? ' (TSan)' : sanitize ? ' (ASan+UBSan)' : ' (no sanitizers)'}`,
);
process.exit(failed === 0 ? 0 : 1);
