/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/**
 * Build and run the native host tests with the platform compiler under sanitizers.
 * `CC`/`CXX` select the compilers; `HAUS_NATIVE_SANITIZE=0` disables sanitizers where the
 * toolchain lacks them (the result is then reported as such, not as sanitizer-verified). Names
 * given as arguments run only those cases: `node packages/native/tools/test.ts tuya crypto`.
 *
 * Everything is compiled first, on all cores, and an object that several cases link is compiled
 * once. The tests then run one after another on a quiet machine, since some of them measure time.
 */

import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildCases, type Case, type Unit } from './cases.ts';
import { compile } from './compile.ts';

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
const objects = new Map<string, { readonly path: string; readonly built: Promise<boolean> }>();

/** The object of a unit. Cases that ask for the same source with the same flags share it. */
function objectOf(unit: Unit): { readonly path: string; readonly built: Promise<boolean> } {
  const key = JSON.stringify([unit.compiler, unit.flags, unit.source]);
  const known = objects.get(key);
  if (known) return known;
  const path = join(out, `unit-${objects.size}.o`);
  const flags = [...unit.flags, ...warnings, ...sanitizers, ...includes];
  const built = compile(unit.compiler, [...flags, '-c', join(root, unit.source), '-o', path]);
  const object = { path, built };
  objects.set(key, object);
  return object;
}

async function build(test: Case): Promise<boolean> {
  const units = (test.units ?? []).map((unit) => ({ unit, object: objectOf(unit) }));
  let ready = true;
  for (const { unit, object } of units)
    if (!(await object.built)) ready = false;
    else if (unit.calls !== undefined && !callsAsExpected(object.path, unit.calls)) ready = false;
  if (!ready) return false;
  return compile(test.compiler, [
    ...test.flags,
    ...warnings,
    ...sanitizers,
    ...includes,
    ...test.sources.map((source) => join(root, source)),
    ...(units.length > 0 ? ['-x', 'none', ...units.map(({ object }) => object.path)] : []),
    ...(test.libs ?? []),
    '-o',
    join(out, test.name),
  ]);
}

let failed = 0;
try {
  const built = await Promise.all(selected.map(build));
  for (const [index, test] of selected.entries()) {
    if (!built[index]) {
      console.error(`${test.name}: build FAILED`);
      failed += 1;
      continue;
    }
    const run = spawnSync(join(out, test.name), [], { stdio: 'inherit' });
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
