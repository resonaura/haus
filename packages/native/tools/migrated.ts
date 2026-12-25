/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/** The units moved from C to C++, each with the C reference its test compares it with. */

export interface Migrated {
  readonly test: string;
  readonly units: readonly string[];
  readonly references: readonly string[];
}

export const migrated: Record<string, Migrated> = {};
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
