/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/**
 * Build and run the native host tests with the platform compiler under sanitizers.
 * `CC`/`CXX` select the compilers; `HAUS_NATIVE_SANITIZE=0` disables sanitizers where the
 * toolchain lacks them (the result is then reported as such, not as sanitizer-verified).
 */

import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const cc = process.env.CC ?? 'cc';
const cxx = process.env.CXX ?? 'c++';
const sanitize = process.env.HAUS_NATIVE_SANITIZE !== '0';
const sanitizers = sanitize
  ? ['-fsanitize=address,undefined', '-fno-sanitize-recover=undefined', '-fno-omit-frame-pointer']
  : [];
const includes = [`-I${join(root, 'include')}`, `-I${join(root, 'generated')}`];
const warnings = ['-Wall', '-Wextra', '-Werror', '-pedantic'];

interface Unit {
  readonly compiler: string;
  readonly flags: readonly string[];
  readonly source: string;
}

interface Case {
  readonly name: string;
  readonly compiler: string;
  readonly flags: readonly string[];
  readonly sources: readonly string[];
  /** Translation units compiled separately (own language and flags) and linked in. */
  readonly units?: readonly Unit[];
}

/** C++23 embedded profile of the native core: no exceptions, no RTTI, size-optimised. */
const embedded = ['-std=c++23', '-fno-exceptions', '-fno-rtti', '-Os'];

/**
 * A migrated C++23 component against the C11 implementation it replaced
 * (`tests/reference/<subsystem>.c`, renamed to `ref_*`), with optional capacity overrides so
 * small tables force eviction and full queues.
 */
function differential(subsystem: string, suffix: string, caps: readonly string[]): Case {
  return {
    name: `${subsystem}-differential${suffix}`,
    compiler: cxx,
    flags: ['-std=c++23', ...caps],
    sources: [`tests/${subsystem}.cpp`],
    units: [
      {
        compiler: cxx,
        flags: [...embedded, ...caps],
        source: `src/${subsystem}/${subsystem}.cpp`,
      },
      {
        compiler: cc,
        flags: ['-std=c11', ...caps, '-include', join(root, 'tests/reference/rename.h')],
        source: `tests/reference/${subsystem}.c`,
      },
    ],
  };
}

const cases: Case[] = [
  { name: 'caps-c11', compiler: cc, flags: ['-std=c11'], sources: ['tests/caps.c'] },
  { name: 'caps-cxx23', compiler: cxx, flags: ['-std=c++23'], sources: ['tests/caps.cpp'] },
  { name: 'camera-c11', compiler: cc, flags: ['-std=c11'], sources: ['tests/camera.c'] },
  {
    name: 'camera-cxx23',
    compiler: cxx,
    flags: ['-std=c++23', '-x', 'c++'],
    sources: ['tests/camera.c'],
  },
  differential('scheduler', '', []),
  differential('scheduler', '-small', ['-DHAUS_SCHED_TASK_CAP=8U', '-DHAUS_POLL_TARGET_CAP=6U']),
  differential('scheduler', '-large', ['-DHAUS_SCHED_TASK_CAP=96U', '-DHAUS_POLL_TARGET_CAP=80U']),
  differential('recovery', '', []),
  differential('recovery', '-small', ['-DHAUS_REC_QUEUE_CAP=4U']),
];

const out = mkdtempSync(join(tmpdir(), 'haus-native-'));
let failed = 0;
try {
  for (const test of cases) {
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
        ...objects,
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
  `${cases.length - failed}/${cases.length} native host tests passed${sanitize ? ' (ASan+UBSan)' : ' (no sanitizers)'}`,
);
process.exit(failed === 0 ? 0 : 1);
