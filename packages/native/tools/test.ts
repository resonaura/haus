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
import { libcrypto, type Library, mbedcrypto, sodium } from './crypto.ts';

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
  /** Library calls the object must make (`needs`) and must not (`avoids`), checked with nm. */
  readonly calls?: { readonly needs: readonly string[]; readonly avoids: readonly string[] };
}

interface Case {
  readonly name: string;
  readonly compiler: string;
  readonly flags: readonly string[];
  readonly sources: readonly string[];
  /** Translation units compiled separately (own language and flags) and linked in. */
  readonly units?: readonly Unit[];
  /** Libraries for the link only (the cryptography adapters' vetted libraries). */
  readonly libs?: readonly string[];
}

/** C++23 embedded profile of the native core: no exceptions, no RTTI, size-optimised. */
const embedded = ['-std=c++23', '-fno-exceptions', '-fno-rtti', '-Os'];

/** A migrated C++23 component: its test, C ABI units and the retired C11 oracles they need. */
interface Migrated {
  readonly test: string;
  readonly units: readonly string[];
  readonly references: readonly string[];
}

const scheduler: Migrated = {
  test: 'tests/scheduler.cpp',
  units: ['src/scheduler/scheduler.cpp'],
  references: ['tests/reference/scheduler.c'],
};
const recovery: Migrated = {
  test: 'tests/recovery.cpp',
  units: ['src/recovery/recovery.cpp'],
  references: ['tests/reference/recovery.c'],
};
const clock: Migrated = {
  test: 'tests/clock.cpp',
  units: ['src/clock/clock.cpp'],
  references: ['tests/reference/clock.c'],
};
const automation: Migrated = {
  test: 'tests/automation.cpp',
  units: ['src/automation/automation.cpp', 'src/clock/clock.cpp', 'src/diag/diag.cpp'],
  references: ['tests/reference/automation.c', 'tests/reference/clock.c', 'tests/reference/diag.c'],
};
const pool: Migrated = {
  test: 'tests/pool.cpp',
  units: ['src/pool/pool.cpp'],
  references: ['tests/reference/pool.c'],
};
const hbus: Migrated = {
  test: 'tests/hbus.cpp',
  units: ['src/sha256/sha256.cpp', 'src/hbus/hbus.cpp'],
  references: ['tests/reference/sha256.c', 'tests/reference/hbus.c'],
};

const storage: Migrated = {
  test: 'tests/storage.cpp',
  units: ['src/sha256/sha256.cpp', 'src/snapshot/snapshot.cpp'],
  references: ['tests/reference/sha256.c', 'tests/reference/storage.c'],
};

const runtime: Migrated = {
  test: 'tests/runtime.cpp',
  units: ['src/runtime/runtime.cpp'],
  references: ['tests/reference/capabilities.c', 'tests/reference/metrics.c'],
};

const health: Migrated = {
  test: 'tests/health.cpp',
  units: ['src/health/health.cpp'],
  references: ['tests/reference/health.c'],
};

const mdns: Migrated = {
  test: 'tests/mdns.cpp',
  units: ['src/mdns/mdns.cpp', 'src/policy/policy.cpp'],
  references: ['tests/reference/net/mdns.c', 'tests/reference/policy.c'],
};

const http: Migrated = {
  test: 'tests/http.cpp',
  units: [
    'src/http/http.cpp',
    'src/policy/policy.cpp',
    'src/pool/pool.cpp',
    'platform/posix/net.cpp',
  ],
  references: ['tests/reference/net/http.c', 'tests/reference/policy.c', 'tests/reference/pool.c'],
};

const mqtt: Migrated = {
  test: 'tests/mqtt.cpp',
  units: [
    'src/mqtt/mqtt.cpp',
    'src/http/http.cpp',
    'src/policy/policy.cpp',
    'src/pool/pool.cpp',
    'platform/posix/net.cpp',
  ],
  references: [
    'tests/reference/net/mqtt.c',
    'tests/reference/net/http.c',
    'tests/reference/policy.c',
    'tests/reference/pool.c',
  ],
};

const driver: Migrated = {
  test: 'tests/driver.cpp',
  units: [
    'src/driver/driver.cpp',
    'src/http/http.cpp',
    'src/mdns/mdns.cpp',
    'src/policy/policy.cpp',
    'src/pool/pool.cpp',
    'platform/posix/net.cpp',
  ],
  references: [
    'tests/reference/net/driver.c',
    'tests/reference/net/http.c',
    'tests/reference/net/mdns.c',
    'tests/reference/policy.c',
    'tests/reference/pool.c',
  ],
};

const lan: Migrated = {
  test: 'tests/lan.cpp',
  units: [
    'src/lan/lan.cpp',
    'src/http/http.cpp',
    'src/policy/policy.cpp',
    'src/pool/pool.cpp',
    'platform/posix/net.cpp',
  ],
  references: [
    'tests/reference/net/govee.c',
    'tests/reference/net/lan.c',
    'tests/reference/net/http.c',
    'tests/reference/policy.c',
    'tests/reference/pool.c',
  ],
};

const tuya: Migrated = {
  test: 'tests/tuya.cpp',
  units: [
    'src/tuya/tuya.cpp',
    'src/http/http.cpp',
    'src/policy/policy.cpp',
    'src/pool/pool.cpp',
    'src/sha256/sha256.cpp',
    'platform/posix/net.cpp',
    'platform/openssl/crypto.cpp',
  ],
  references: [
    'tests/reference/net/tuya.c',
    'tests/reference/net/http.c',
    'tests/reference/policy.c',
    'tests/reference/pool.c',
    'tests/reference/sha256.c',
  ],
};

const pairing: Migrated = {
  test: 'tests/pairing.cpp',
  units: ['src/pairing/pairing.cpp', 'platform/posix/entropy.cpp', 'platform/openssl/crypto.cpp'],
  references: ['tests/reference/net/pairing.c', 'tests/reference/sha256.c', 'tests/reference/net/curve.c'],
};

const hap: Migrated = {
  test: 'tests/hap.cpp',
  units: [
    'src/hap/hap.cpp',
    'src/pairing/pairing.cpp',
    'src/http/http.cpp',
    'src/mdns/mdns.cpp',
    'src/policy/policy.cpp',
    'src/pool/pool.cpp',
    'src/camera/camera.cpp',
    'platform/posix/net.cpp',
    'platform/posix/entropy.cpp',
    'platform/openssl/crypto.cpp',
  ],
  references: [
    'tests/reference/net/hap.c',
    'tests/reference/net/pairing.c',
    'tests/reference/net/http.c',
    'tests/reference/policy.c',
    'tests/reference/pool.c',
    'tests/reference/sha256.c',
  ],
};

const admission: Migrated = {
  test: 'tests/admission.cpp',
  units: [
    'src/camera/camera.cpp',
    'src/admission/admission.cpp',
    'src/protocols/protocols.cpp',
    'src/policy/policy.cpp',
  ],
  references: [
    'tests/reference/camera.c',
    'tests/reference/admission.c',
    'tests/reference/protocols.c',
    'tests/reference/policy.c',
  ],
};

const protocols: Migrated = {
  test: 'tests/protocols.cpp',
  units: ['src/policy/policy.cpp', 'src/protocols/protocols.cpp'],
  references: ['tests/reference/policy.c', 'tests/reference/protocols.c'],
};
const state: Migrated = {
  test: 'tests/state.cpp',
  units: ['src/state/state.cpp'],
  references: ['tests/reference/state.c'],
};

/**
 * The component against its oracle (renamed to `ref_*` by `tests/reference/rename.h`), with
 * optional capacity overrides so small tables force eviction and full queues.
 */
const none: Library = { cflags: [], libs: [] };

/** A migrated component's differential case; `lib` is a vetted library its adapters (and oracle) use. */
function differential(
  name: string,
  m: Migrated,
  caps: readonly string[],
  lib: Library = none,
): Case {
  return {
    name,
    compiler: cxx,
    flags: ['-std=c++23', ...caps, ...lib.cflags],
    sources: [m.test],
    units: [
      ...m.units.map((source) => ({
        compiler: cxx,
        flags: [...embedded, ...caps, ...lib.cflags],
        source,
      })),
      ...m.references.map((source) => ({
        compiler: cc,
        flags: [
          '-std=c11',
          ...caps,
          ...lib.cflags,
          '-include',
          join(root, 'tests/reference/rename.h'),
        ],
        source,
      })),
    ],
    libs: lib.libs,
  };
}

/**
 * OpenSSL's adapter is the hosts' production one: its exponentiation must reach OpenSSL's
 * constant-time ladder and never the word-base path that ignores secret exponents (audit C4).
 */
const opensslAdapter = (flags: readonly string[]): Unit => ({
  compiler: cxx,
  flags,
  source: 'platform/openssl/crypto.cpp',
  calls: {
    needs: ['BN_mod_exp_mont_consttime'],
    avoids: ['BN_mod_exp', 'BN_mod_exp_mont', 'BN_mod_exp_mont_word', 'BN_mod_exp_simple'],
  },
});

/** The adapters side by side: the ESP ones (mbedTLS, libsodium) renamed haus_esp_* beside OpenSSL's. */
function adapters(): Case {
  const openssl = libcrypto();
  const mbed = mbedcrypto();
  const na = sodium();
  const esp = ['-include', join(root, 'tests/crypto/esp.h')];
  return {
    name: 'crypto',
    compiler: cxx,
    flags: ['-std=c++23', ...openssl.cflags],
    sources: ['tests/crypto.cpp'],
    units: [
      opensslAdapter([...embedded, ...openssl.cflags]),
      { compiler: cxx, flags: [...embedded, ...mbed.cflags, ...esp], source: 'platform/mbedtls/crypto.cpp' },
      { compiler: cxx, flags: [...embedded, ...na.cflags, ...esp], source: 'platform/sodium/curve.cpp' },
    ],
    libs: [...openssl.libs, ...mbed.libs, ...na.libs],
  };
}

/** The camera classifier, linked into the tests that run the vectors shared with TypeScript. */
const cameraUnit: Unit = { compiler: cxx, flags: embedded, source: 'src/camera/camera.cpp' };

const cases: Case[] = [
  { name: 'caps-c11', compiler: cc, flags: ['-std=c11'], sources: ['tests/caps.c'] },
  { name: 'caps-cxx23', compiler: cxx, flags: ['-std=c++23'], sources: ['tests/caps.cpp'] },
  {
    name: 'camera-c11',
    compiler: cc,
    flags: ['-std=c11'],
    sources: ['tests/camera.c'],
    units: [cameraUnit],
  },
  {
    name: 'camera-cxx23',
    compiler: cxx,
    flags: ['-std=c++23', '-x', 'c++'],
    sources: ['tests/camera.c'],
    units: [cameraUnit],
  },
  {
    name: 'target-esp32',
    compiler: cc,
    flags: ['-std=c11', '-DESP_PLATFORM', `-I${join(root, 'tests/target')}`],
    sources: ['tests/target.c'],
  },
  differential('scheduler', scheduler, []),
  differential('scheduler-small', scheduler, [
    '-DHAUS_SCHED_TASK_CAP=8U',
    '-DHAUS_POLL_TARGET_CAP=6U',
  ]),
  differential('scheduler-large', scheduler, [
    '-DHAUS_SCHED_TASK_CAP=96U',
    '-DHAUS_POLL_TARGET_CAP=80U',
  ]),
  differential('recovery', recovery, []),
  differential('recovery-small', recovery, ['-DHAUS_REC_QUEUE_CAP=4U']),
  differential('state', state, []),
  differential('state-esp32', state, ['-DCONFIG_IDF_TARGET_ESP32']),
  differential('clock', clock, []),
  differential('automation', automation, []),
  differential('automation-compact', automation, ['-DHAUS_EMBEDDED_COMPACT']),
  differential('pool', pool, []),
  differential('protocols', protocols, []),
  differential('protocols-compact', protocols, ['-DHAUS_EMBEDDED_COMPACT']),
  differential('hbus', hbus, []),
  differential('storage', storage, []),
  differential('storage-nvs', storage, ['-DCONFIG_NVS_ENCRYPTION=1']),
  differential('admission', admission, []),
  differential('health', health, []),
  differential('mdns', mdns, []),
  differential('http', http, ['-pthread']),
  differential('mqtt', mqtt, ['-pthread']),
  differential('driver', driver, ['-pthread']),
  differential('lan', lan, ['-pthread', '-DHAUS_DRV_ALL']),
  adapters(),
  differential('tuya', tuya, ['-pthread', '-DHAUS_DRV_ALL'], libcrypto()),
  differential('pairing', pairing, [], libcrypto()),
  differential('hap', hap, ['-pthread'], libcrypto()),
  differential('runtime', runtime, []),
  differential('runtime-esp32', runtime, ['-DCONFIG_IDF_TARGET_ESP32']),
  differential('runtime-esp32s3', runtime, ['-DCONFIG_IDF_TARGET_ESP32S3']),
  differential('runtime-esp32p4', runtime, ['-DCONFIG_IDF_TARGET_ESP32P4']),
  differential('runtime-esp32p4-c5', runtime, [
    '-DCONFIG_IDF_TARGET_ESP32P4',
    '-DCONFIG_ESP_HOSTED_CP_TARGET_ESP32C5',
  ]),
];

/** The library functions an object calls: its undefined symbols, without Mach-O's underscore. */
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
        // A test compiled with `-x c++` must not read the unit objects as source.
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
  `${selected.length - failed}/${selected.length} native host tests passed${sanitize ? ' (ASan+UBSan)' : ' (no sanitizers)'}`,
);
process.exit(failed === 0 ? 0 : 1);
