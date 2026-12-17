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

const migrated: Record<string, Migrated> = {
  scheduler: {
    test: 'tests/scheduler.cpp',
    units: ['src/scheduler/scheduler.cpp'],
    references: ['tests/reference/scheduler.c'],
  },
  recovery: {
    test: 'tests/recovery.cpp',
    units: ['src/recovery/recovery.cpp'],
    references: ['tests/reference/recovery.c'],
  },
  clock: {
    test: 'tests/clock.cpp',
    units: ['src/clock/clock.cpp'],
    references: ['tests/reference/clock.c'],
  },
  automation: {
    test: 'tests/automation.cpp',
    units: ['src/automation/automation.cpp', 'src/clock/clock.cpp', 'src/diag/diag.cpp'],
    references: [
      'tests/reference/automation.c',
      'tests/reference/clock.c',
      'tests/reference/diag.c',
    ],
  },
  pool: {
    test: 'tests/pool.cpp',
    units: ['src/pool/pool.cpp'],
    references: ['tests/reference/pool.c'],
  },
  hbus: {
    test: 'tests/hbus.cpp',
    units: ['src/sha256/sha256.cpp', 'src/hbus/hbus.cpp'],
    references: ['tests/reference/sha256.c', 'tests/reference/hbus.c'],
  },
  storage: {
    test: 'tests/storage.cpp',
    units: ['src/sha256/sha256.cpp', 'src/snapshot/snapshot.cpp'],
    references: ['tests/reference/sha256.c', 'tests/reference/storage.c'],
  },
  runtime: {
    test: 'tests/runtime.cpp',
    units: ['src/runtime/runtime.cpp'],
    references: ['tests/reference/capabilities.c', 'tests/reference/metrics.c'],
  },
  health: {
    test: 'tests/health.cpp',
    units: ['src/health/health.cpp'],
    references: ['tests/reference/health.c'],
  },
  mdns: {
    test: 'tests/mdns.cpp',
    units: ['src/mdns/mdns.cpp', 'src/policy/policy.cpp'],
    references: ['tests/reference/net/mdns.c', 'tests/reference/policy.c'],
  },
  http: {
    test: 'tests/http.cpp',
    units: [
      'src/http/http.cpp',
      'src/policy/policy.cpp',
      'src/pool/pool.cpp',
      'platform/posix/net.cpp',
    ],
    references: [
      'tests/reference/net/http.c',
      'tests/reference/policy.c',
      'tests/reference/pool.c',
    ],
  },
  mqtt: {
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
  },
  driver: {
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
  },
  lan: {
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
  },
  tuya: {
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
  },
  pairing: {
    test: 'tests/pairing.cpp',
    units: ['src/pairing/pairing.cpp', 'platform/posix/entropy.cpp', 'platform/openssl/crypto.cpp'],
    references: [
      'tests/reference/net/pairing.c',
      'tests/reference/sha256.c',
      'tests/reference/net/curve.c',
    ],
  },
  hap: {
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
  },
  admission: {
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
  },
  protocols: {
    test: 'tests/protocols.cpp',
    units: ['src/policy/policy.cpp', 'src/protocols/protocols.cpp'],
    references: ['tests/reference/policy.c', 'tests/reference/protocols.c'],
  },
  state: {
    test: 'tests/state.cpp',
    units: ['src/state/state.cpp'],
    references: ['tests/reference/state.c'],
  },
};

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

  const makeHubUnits = (extra: string[] = []): Unit[] =>
    [
      'src/hub/hub.cpp',
      'src/cluster/cluster.cpp',
      'src/api/api.cpp',
      'src/auth/auth.cpp',
      'src/domain/domain.cpp',
      'src/journal/journal.cpp',
      'src/sha256/sha256.cpp',
      'src/snapshot/snapshot.cpp',
      'src/pairing/pairing.cpp',
      'src/hap/hap.cpp',
      'src/esphome/esphome.cpp',
      'src/http/http.cpp',
      'src/lan/lan.cpp',
      'src/tuya/tuya.cpp',
      'src/mqtt/mqtt.cpp',
      'src/mdns/mdns.cpp',
      'src/policy/policy.cpp',
      'src/pool/pool.cpp',
      'src/protocols/protocols.cpp',
      'src/admission/admission.cpp',
      'src/camera/camera.cpp',
      'src/runtime/runtime.cpp',
      'src/state/state.cpp',
      'src/scheduler/scheduler.cpp',
      'src/recovery/recovery.cpp',
      'src/automation/automation.cpp',
      'src/clock/clock.cpp',
      'src/diag/diag.cpp',
      'platform/posix/net.cpp',
      'platform/posix/entropy.cpp',
    ]
      .map((source): Unit => ({ compiler: cxx, flags: [...embedded, '-DHAUS_DRV_ALL', ...extra], source }))
      .concat([{ compiler: cxx, flags: [...embedded, ...openssl.cflags, ...extra], source: 'platform/openssl/crypto.cpp' }]);
  const hubUnits = makeHubUnits();

  return [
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
        { compiler: cxx, flags: embedded, source: 'src/ota/ota.cpp' },
        { compiler: cxx, flags: embedded, source: 'src/pairing/pairing.cpp' },
        { compiler: cxx, flags: embedded, source: 'src/sha256/sha256.cpp' },
        { compiler: cxx, flags: embedded, source: 'platform/posix/entropy.cpp' },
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
        { compiler: cxx, flags: embedded, source: 'src/cluster/cluster.cpp' },
        { compiler: cxx, flags: embedded, source: 'src/admission/admission.cpp' },
        { compiler: cxx, flags: embedded, source: 'src/camera/camera.cpp' },
        { compiler: cxx, flags: embedded, source: 'src/protocols/protocols.cpp' },
        { compiler: cxx, flags: embedded, source: 'src/policy/policy.cpp' },
        { compiler: cxx, flags: embedded, source: 'src/domain/domain.cpp' },
        { compiler: cxx, flags: embedded, source: 'src/sha256/sha256.cpp' },
        { compiler: cxx, flags: embedded, source: 'src/snapshot/snapshot.cpp' },
        { compiler: cxx, flags: embedded, source: 'src/pairing/pairing.cpp' },
        { compiler: cxx, flags: embedded, source: 'platform/posix/entropy.cpp' },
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
        { compiler: cxx, flags: embedded, source: 'src/esphome/esphome.cpp' },
        { compiler: cxx, flags: embedded, source: 'src/pairing/pairing.cpp' },
        { compiler: cxx, flags: embedded, source: 'src/sha256/sha256.cpp' },
        { compiler: cxx, flags: embedded, source: 'src/http/http.cpp' },
        { compiler: cxx, flags: embedded, source: 'src/policy/policy.cpp' },
        { compiler: cxx, flags: embedded, source: 'src/pool/pool.cpp' },
        { compiler: cxx, flags: embedded, source: 'platform/posix/net.cpp' },
        { compiler: cxx, flags: embedded, source: 'platform/posix/entropy.cpp' },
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
        { compiler: cxx, flags: embedded, source: 'src/domain/domain.cpp' },
        { compiler: cxx, flags: embedded, source: 'src/journal/journal.cpp' },
        { compiler: cxx, flags: embedded, source: 'src/sha256/sha256.cpp' },
        { compiler: cxx, flags: embedded, source: 'src/snapshot/snapshot.cpp' },
        { compiler: cxx, flags: embedded, source: 'src/pairing/pairing.cpp' },
        { compiler: cxx, flags: embedded, source: 'platform/posix/entropy.cpp' },
        {
          compiler: cxx,
          flags: [...embedded, ...openssl.cflags],
          source: 'platform/openssl/crypto.cpp',
        },
      ],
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
      name: 'hub-memory',
      compiler: cxx,
      flags: ['-std=c++23', '-pthread', '-DHAUS_DRV_ALL', '-DHAUS_EMBEDDED_COMPACT', ...openssl.cflags],
      sources: ['tests/hub/memory.cpp'],
      units: makeHubUnits(['-DHAUS_EMBEDDED_COMPACT']),
      libs: openssl.libs,
    },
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
