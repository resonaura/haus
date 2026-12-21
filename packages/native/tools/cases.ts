/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { join } from 'node:path';
import { libcrypto, type Library, mbedcrypto, sodium } from './crypto.ts';

export interface Unit {
  readonly compiler: string;
  readonly flags: readonly string[];
  readonly source: string;
  readonly calls?: { readonly needs: readonly string[]; readonly avoids: readonly string[] };
}

export interface Case {
  readonly name: string;
  readonly compiler: string;
  readonly flags: readonly string[];
  readonly sources: readonly string[];
  readonly units?: readonly Unit[];
  readonly libs?: readonly string[];
}

interface Migrated {
  readonly test: string;
  readonly units: readonly string[];
  readonly references: readonly string[];
}

export const embedded = ['-std=c++23', '-fno-exceptions', '-fno-rtti', '-Os'] as const;
const none: Library = { cflags: [], libs: [] };

const migrated: Record<string, Migrated> = {};
const addDiff = (k: string, test: string, units: string, refs: string) => {
  migrated[k] = { test, units: units.split(','), references: refs.split(',') };
};
addDiff(
  'scheduler',
  'tests/scheduler.cpp',
  'src/scheduler/scheduler.cpp',
  'tests/reference/scheduler.c',
);
addDiff(
  'recovery',
  'tests/recovery.cpp',
  'src/recovery/recovery.cpp',
  'tests/reference/recovery.c',
);
addDiff('clock', 'tests/clock.cpp', 'src/clock/clock.cpp', 'tests/reference/clock.c');
addDiff(
  'automation',
  'tests/automation.cpp',
  'src/automation/automation.cpp,src/clock/clock.cpp,src/diag/diag.cpp',
  'tests/reference/automation.c,tests/reference/clock.c,tests/reference/diag.c',
);
addDiff('pool', 'tests/pool.cpp', 'src/pool/pool.cpp', 'tests/reference/pool.c');
addDiff(
  'hbus',
  'tests/hbus.cpp',
  'src/sha256/sha256.cpp,src/hbus/hbus.cpp',
  'tests/reference/sha256.c,tests/reference/hbus.c',
);
addDiff(
  'storage',
  'tests/storage.cpp',
  'src/sha256/sha256.cpp,src/snapshot/snapshot.cpp',
  'tests/reference/sha256.c,tests/reference/storage.c',
);
addDiff(
  'runtime',
  'tests/runtime.cpp',
  'src/runtime/runtime.cpp',
  'tests/reference/capabilities.c,tests/reference/metrics.c',
);
addDiff('health', 'tests/health.cpp', 'src/health/health.cpp', 'tests/reference/health.c');
addDiff(
  'mdns',
  'tests/mdns.cpp',
  'src/mdns/mdns.cpp,src/policy/policy.cpp',
  'tests/reference/net/mdns.c,tests/reference/policy.c',
);
addDiff(
  'http',
  'tests/http.cpp',
  'src/http/http.cpp,src/policy/policy.cpp,src/pool/pool.cpp,platform/posix/net.cpp',
  'tests/reference/net/http.c,tests/reference/policy.c,tests/reference/pool.c',
);
addDiff(
  'mqtt',
  'tests/mqtt.cpp',
  'src/mqtt/mqtt.cpp,src/http/http.cpp,src/policy/policy.cpp,src/pool/pool.cpp,platform/posix/net.cpp',
  'tests/reference/net/mqtt.c,tests/reference/net/http.c,tests/reference/policy.c,tests/reference/pool.c',
);
addDiff(
  'driver',
  'tests/driver.cpp',
  'src/driver/driver.cpp,src/http/http.cpp,src/mdns/mdns.cpp,src/policy/policy.cpp,src/pool/pool.cpp,platform/posix/net.cpp',
  'tests/reference/net/driver.c,tests/reference/net/http.c,tests/reference/net/mdns.c,tests/reference/policy.c,tests/reference/pool.c',
);
addDiff(
  'lan',
  'tests/lan.cpp',
  'src/lan/lan.cpp,src/http/http.cpp,src/policy/policy.cpp,src/pool/pool.cpp,platform/posix/net.cpp',
  'tests/reference/net/govee.c,tests/reference/net/lan.c,tests/reference/net/http.c,tests/reference/policy.c,tests/reference/pool.c',
);
addDiff(
  'tuya',
  'tests/tuya.cpp',
  'src/tuya/tuya.cpp,src/http/http.cpp,src/policy/policy.cpp,src/pool/pool.cpp,src/sha256/sha256.cpp,platform/posix/net.cpp,platform/openssl/crypto.cpp',
  'tests/reference/net/tuya.c,tests/reference/net/http.c,tests/reference/policy.c,tests/reference/pool.c,tests/reference/sha256.c',
);
addDiff(
  'pairing',
  'tests/pairing.cpp',
  'src/pairing/pairing.cpp,platform/posix/entropy.cpp,platform/openssl/crypto.cpp',
  'tests/reference/net/pairing.c,tests/reference/sha256.c,tests/reference/net/curve.c',
);
addDiff(
  'hap',
  'tests/hap.cpp',
  'src/hap/hap.cpp,src/pairing/pairing.cpp,src/http/http.cpp,src/mdns/mdns.cpp,src/policy/policy.cpp,src/pool/pool.cpp,src/camera/camera.cpp,platform/posix/net.cpp,platform/posix/entropy.cpp,platform/openssl/crypto.cpp',
  'tests/reference/net/hap.c,tests/reference/net/pairing.c,tests/reference/net/http.c,tests/reference/policy.c,tests/reference/pool.c,tests/reference/sha256.c',
);
addDiff(
  'admission',
  'tests/admission.cpp',
  'src/camera/camera.cpp,src/admission/admission.cpp,src/protocols/protocols.cpp,src/policy/policy.cpp',
  'tests/reference/camera.c,tests/reference/admission.c,tests/reference/protocols.c,tests/reference/policy.c',
);
addDiff(
  'protocols',
  'tests/protocols.cpp',
  'src/policy/policy.cpp,src/protocols/protocols.cpp',
  'tests/reference/policy.c,tests/reference/protocols.c',
);
addDiff('state', 'tests/state.cpp', 'src/state/state.cpp', 'tests/reference/state.c');

export function buildCases(root: string, cc: string, cxx: string): Case[] {
  const diff = (name: string, m: Migrated, caps: readonly string[], lib: Library = none): Case => ({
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
  });

  const openssl = libcrypto();
  const mbed = mbedcrypto();
  const na = sodium();
  const esp = ['-include', join(root, 'tests/crypto/esp.h')];
  const cameraUnit: Unit = { compiler: cxx, flags: embedded, source: 'src/camera/camera.cpp' };

  const hubMods =
    'hub,cluster,api,auth,domain,journal,sha256,snapshot,pairing,hap,esphome,http,lan,tuya,mqtt,mdns,policy,pool,protocols,admission,camera,runtime,state,scheduler,sched,recovery,automation,clock,diag,pq'.split(
      ',',
    );
  const pqInc = ['-isystem', join(root, 'vendor'), '-isystem', join(root, 'vendor/pqca')];
  const pqCUnits: Unit[] = ['src/pq/pq_mlkem.c', 'src/pq/pq_mldsa.c'].map((source) => ({
    compiler: cc,
    flags: ['-std=c99', '-Os', ...pqInc],
    source,
  }));
  const makeUnits = (mods: readonly string[], extra: string[] = []): Unit[] =>
    mods.map((source): Unit => ({ compiler: cxx, flags: [...embedded, ...extra], source }));
  const makeHubUnits = (extra: string[] = []): Unit[] =>
    [...hubMods.map((m) => `src/${m}/${m}.cpp`), 'platform/posix/net.cpp', 'platform/posix/entropy.cpp']
      .map((source): Unit => ({
        compiler: cxx,
        flags: [...embedded, '-DHAUS_DRV_ALL', ...(source === 'src/pq/pq.cpp' ? pqInc : []), ...extra],
        source,
      }))
      .concat(pqCUnits, [
        { compiler: cxx, flags: [...embedded, ...openssl.cflags, ...extra], source: 'platform/openssl/crypto.cpp' },
      ]);
  const hubUnits = makeHubUnits();
  const schedExecMods = [
    'src/sched/sched.cpp',
    'src/scheduler/scheduler.cpp',
    'src/domain/domain.cpp',
    'src/sha256/sha256.cpp',
    'src/snapshot/snapshot.cpp',
    'src/pairing/pairing.cpp',
    'platform/posix/entropy.cpp',
  ];
  const makeSchedExecUnits = (extra: string[] = []): Unit[] => [
    ...makeUnits(schedExecMods, extra),
    { compiler: cxx, flags: [...embedded, ...openssl.cflags, ...extra], source: 'platform/openssl/crypto.cpp' },
  ];

  return [
    { name: 'caps-c11', compiler: cc, flags: ['-std=c11'], sources: ['tests/caps.c'] },
    { name: 'caps-cxx23', compiler: cxx, flags: ['-std=c++23'], sources: ['tests/caps.cpp'] },
    { name: 'camera-c11', compiler: cc, flags: ['-std=c11'], sources: ['tests/camera.c'], units: [cameraUnit] },
    { name: 'camera-cxx23', compiler: cxx, flags: ['-std=c++23', '-x', 'c++'], sources: ['tests/camera.c'], units: [cameraUnit] },
    { name: 'target-esp32', compiler: cc, flags: ['-std=c11', '-DESP_PLATFORM', `-I${join(root, 'tests/target')}`], sources: ['tests/target.c'] },
    diff('scheduler', migrated.scheduler, []),
    diff('scheduler-small', migrated.scheduler, [
      '-DHAUS_SCHED_TASK_CAP=8U',
      '-DHAUS_POLL_TARGET_CAP=6U',
    ]),
    diff('scheduler-large', migrated.scheduler, [
      '-DHAUS_SCHED_TASK_CAP=96U',
      '-DHAUS_POLL_TARGET_CAP=80U',
    ]),
    diff('recovery', migrated.recovery, []),
    diff('recovery-small', migrated.recovery, ['-DHAUS_REC_QUEUE_CAP=4U']),
    diff('state', migrated.state, []),
    diff('state-esp32', migrated.state, ['-DCONFIG_IDF_TARGET_ESP32']),
    diff('clock', migrated.clock, []),
    diff('automation', migrated.automation, []),
    diff('automation-compact', migrated.automation, ['-DHAUS_EMBEDDED_COMPACT']),
    diff('pool', migrated.pool, []),
    diff('protocols', migrated.protocols, []),
    diff('protocols-compact', migrated.protocols, ['-DHAUS_EMBEDDED_COMPACT']),
    diff('hbus', migrated.hbus, []),
    diff('storage', migrated.storage, []),
    diff('storage-nvs', migrated.storage, ['-DCONFIG_NVS_ENCRYPTION=1']),
    diff('admission', migrated.admission, []),
    diff('health', migrated.health, []),
    diff('mdns', migrated.mdns, []),
    diff('http', migrated.http, ['-pthread']),
    diff('mqtt', migrated.mqtt, ['-pthread']),
    diff('driver', migrated.driver, ['-pthread']),
    diff('lan', migrated.lan, ['-pthread', '-DHAUS_DRV_ALL']),
    {
      name: 'crypto',
      compiler: cxx,
      flags: ['-std=c++23', ...openssl.cflags],
      sources: ['tests/crypto.cpp'],
      units: [
        {
          compiler: cxx,
          flags: [...embedded, ...openssl.cflags],
          source: 'platform/openssl/crypto.cpp',
          calls: {
            needs: ['BN_mod_exp_mont_consttime'],
            avoids: ['BN_mod_exp', 'BN_mod_exp_mont', 'BN_mod_exp_mont_word', 'BN_mod_exp_simple'],
          },
        },
        {
          compiler: cxx,
          flags: [...embedded, ...mbed.cflags, ...esp],
          source: 'platform/mbedtls/crypto.cpp',
        },
        {
          compiler: cxx,
          flags: [...embedded, ...na.cflags, ...esp],
          source: 'platform/sodium/curve.cpp',
        },
      ],
      libs: [...openssl.libs, ...mbed.libs, ...na.libs],
    },
    diff('tuya', migrated.tuya, ['-pthread', '-DHAUS_DRV_ALL'], openssl),
    diff('pairing', migrated.pairing, [], openssl),
    diff('hap', migrated.hap, ['-pthread'], openssl),
    {
      name: 'ota',
      compiler: cxx,
      flags: ['-std=c++23', ...openssl.cflags],
      sources: ['tests/ota/ota.cpp'],
      units: [
        ...makeUnits([
          'src/ota/ota.cpp',
          'src/pairing/pairing.cpp',
          'src/sha256/sha256.cpp',
          'platform/posix/entropy.cpp',
        ]),
        {
          compiler: cxx,
          flags: [...embedded, ...openssl.cflags],
          source: 'platform/openssl/crypto.cpp',
        },
      ],
      libs: openssl.libs,
    },
    {
      name: 'cluster',
      compiler: cxx,
      flags: ['-std=c++23', ...openssl.cflags],
      sources: ['tests/cluster/cluster.cpp'],
      units: [
        ...makeUnits([
          'src/cluster/cluster.cpp',
          'src/admission/admission.cpp',
          'src/camera/camera.cpp',
          'src/protocols/protocols.cpp',
          'src/policy/policy.cpp',
          'src/domain/domain.cpp',
          'src/sha256/sha256.cpp',
          'src/snapshot/snapshot.cpp',
          'src/pairing/pairing.cpp',
          'platform/posix/entropy.cpp',
        ]),
        {
          compiler: cxx,
          flags: [...embedded, ...openssl.cflags],
          source: 'platform/openssl/crypto.cpp',
        },
      ],
      libs: openssl.libs,
    },
    {
      name: 'esphome',
      compiler: cxx,
      flags: ['-std=c++23', '-pthread', ...openssl.cflags],
      sources: ['tests/net/esphome.cpp'],
      units: [
        ...makeUnits([
          'src/esphome/esphome.cpp',
          'src/pairing/pairing.cpp',
          'src/sha256/sha256.cpp',
          'src/http/http.cpp',
          'src/policy/policy.cpp',
          'src/pool/pool.cpp',
          'platform/posix/net.cpp',
          'platform/posix/entropy.cpp',
        ]),
        {
          compiler: cxx,
          flags: [...embedded, ...openssl.cflags],
          source: 'platform/openssl/crypto.cpp',
        },
      ],
      libs: openssl.libs,
    },
    {
      name: 'domain',
      compiler: cxx,
      flags: ['-std=c++23', ...openssl.cflags],
      sources: ['tests/storage/domain.cpp'],
      units: [
        ...makeUnits([
          'src/domain/domain.cpp',
          'src/journal/journal.cpp',
          'src/sha256/sha256.cpp',
          'src/snapshot/snapshot.cpp',
          'src/pairing/pairing.cpp',
          'platform/posix/entropy.cpp',
        ]),
        {
          compiler: cxx,
          flags: [...embedded, ...openssl.cflags],
          source: 'platform/openssl/crypto.cpp',
        },
      ],
      libs: openssl.libs,
    },
    {
      name: 'sched-exec',
      compiler: cxx,
      flags: ['-std=c++23', ...openssl.cflags],
      sources: ['tests/sched/exec.cpp'],
      units: makeSchedExecUnits(),
      libs: openssl.libs,
    },
    {
      name: 'sched-exec-compact',
      compiler: cxx,
      flags: ['-std=c++23', '-DHAUS_EMBEDDED_COMPACT', ...openssl.cflags],
      sources: ['tests/sched/exec.cpp'],
      units: makeSchedExecUnits(['-DHAUS_EMBEDDED_COMPACT']),
      libs: openssl.libs,
    },
    {
      name: 'pq',
      compiler: cxx,
      flags: ['-std=c++23', '-pthread', '-DHAUS_DRV_ALL', ...openssl.cflags],
      sources: ['tests/crypto/pq.cpp'],
      units: hubUnits,
      libs: openssl.libs,
    },
    {
      name: 'auth-security',
      compiler: cxx,
      flags: ['-std=c++23', '-pthread', '-DHAUS_DRV_ALL', ...openssl.cflags],
      sources: ['tests/auth/security.cpp'],
      units: hubUnits,
      libs: openssl.libs,
    },
    {
      name: 'hub',
      compiler: cxx,
      flags: ['-std=c++23', '-pthread', '-DHAUS_DRV_ALL', ...openssl.cflags],
      sources: ['tests/hub/vertical.cpp'],
      units: hubUnits,
      libs: openssl.libs,
    },
    {
      name: 'matter-lifecycle',
      compiler: cxx,
      flags: ['-std=c++23', '-pthread', '-DHAUS_DRV_ALL', ...openssl.cflags],
      sources: ['tests/matter/lifecycle.cpp'],
      units: hubUnits,
      libs: openssl.libs,
    },
    {
      name: 'hub-memory',
      compiler: cxx,
      flags: [
        '-std=c++23',
        '-pthread',
        '-DHAUS_DRV_ALL',
        '-DHAUS_EMBEDDED_COMPACT',
        ...openssl.cflags,
      ],
      sources: ['tests/hub/memory.cpp'],
      units: makeHubUnits(['-DHAUS_EMBEDDED_COMPACT']),
      libs: openssl.libs,
    },
    {
      name: 'hub-concurrency',
      compiler: cxx,
      flags: ['-std=c++23', '-pthread', '-DHAUS_DRV_ALL', ...openssl.cflags],
      sources: ['tests/sched/concurrency.cpp'],
      units: hubUnits,
      libs: openssl.libs,
    },
    {
      name: 'hub-concurrency-compact',
      compiler: cxx,
      flags: [
        '-std=c++23',
        '-pthread',
        '-DHAUS_DRV_ALL',
        '-DHAUS_EMBEDDED_COMPACT',
        ...openssl.cflags,
      ],
      sources: ['tests/sched/concurrency.cpp'],
      units: makeHubUnits(['-DHAUS_EMBEDDED_COMPACT']),
      libs: openssl.libs,
    },
    {
      name: 'hub-events',
      compiler: cxx,
      flags: ['-std=c++23', '-pthread', '-DHAUS_DRV_ALL', ...openssl.cflags],
      sources: ['tests/sched/events.cpp'],
      units: hubUnits,
      libs: openssl.libs,
    },
    {
      name: 'hub-events-compact',
      compiler: cxx,
      flags: [
        '-std=c++23',
        '-pthread',
        '-DHAUS_DRV_ALL',
        '-DHAUS_EMBEDDED_COMPACT',
        ...openssl.cflags,
      ],
      sources: ['tests/sched/events.cpp'],
      units: makeHubUnits(['-DHAUS_EMBEDDED_COMPACT']),
      libs: openssl.libs,
    },
    ...[false, true].map((compact) => {
      const profile = compact ? ['-DHAUS_EMBEDDED_COMPACT'] : [];
      return {
        name: compact ? 'hub-scenes-compact' : 'hub-scenes',
        compiler: cxx,
        flags: ['-std=c++23', '-pthread', '-DHAUS_DRV_ALL', ...profile, ...openssl.cflags],
        sources: ['tests/sched/scenes.cpp'],
        units: makeHubUnits(profile),
        libs: openssl.libs,
      };
    }),
    diff('runtime', migrated.runtime, []),
    diff('runtime-esp32', migrated.runtime, ['-DCONFIG_IDF_TARGET_ESP32']),
    diff('runtime-esp32s3', migrated.runtime, ['-DCONFIG_IDF_TARGET_ESP32S3']),
    diff('runtime-esp32p4', migrated.runtime, ['-DCONFIG_IDF_TARGET_ESP32P4']),
    diff('runtime-esp32p4-c5', migrated.runtime, [
      '-DCONFIG_IDF_TARGET_ESP32P4',
      '-DCONFIG_ESP_HOSTED_CP_TARGET_ESP32C5',
    ]),
  ];
}
