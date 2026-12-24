/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/**
 * Compiles the portable C++23 Haus Nano TLS/HTTPS host runner (`nano-tls-server.cpp`)
 * against the real native core units and OpenSSL (`libssl` + `libcrypto`).
 */

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compile } from './compile.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = resolve(root, '../..');
const compact = process.argv.includes('--compact');
const outDir = join(repoRoot, '.cache', 'nano', compact ? 'host-tls-compact' : 'host-tls');
const outBin = join(outDir, 'nano-tls-server');

const coreUnits = [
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
  'src/sched/sched.cpp',
  'src/recovery/recovery.cpp',
  'src/automation/automation.cpp',
  'src/clock/clock.cpp',
  'src/diag/diag.cpp',
  'src/pq/pq.cpp',
  'src/pq/pq_mlkem.c',
  'src/pq/pq_mldsa.c',
  'platform/posix/net.cpp',
  'platform/posix/entropy.cpp',
  'platform/openssl/crypto.cpp',
  'tools/nano-tls-server.cpp',
];

function pkgFlags(option: '--cflags' | '--libs'): string[] {
  const res = spawnSync('pkg-config', [option, 'libssl', 'libcrypto'], { encoding: 'utf8' });
  if (res.status !== 0) return option === '--libs' ? ['-lssl', '-lcrypto'] : [];
  return res.stdout
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .flatMap((f) => (f.startsWith('-I') ? ['-isystem', f.slice(2)] : [f]));
}

function newestHeaderMtime(dir: string): number {
  let latest = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    const m = entry.isDirectory() ? newestHeaderMtime(full) : statSync(full).mtimeMs;
    if (m > latest) latest = m;
  }
  return latest;
}

export async function ensureNanoTlsServerBinary(): Promise<string> {
  mkdirSync(outDir, { recursive: true });
  const lockDir = join(outDir, '.build.lock');
  const waitStart = Date.now();
  let locked = false;
  while (!locked) {
    try {
      mkdirSync(lockDir);
      locked = true;
    } catch {
      if (Date.now() - waitStart > 120_000) {
        rmSync(lockDir, { recursive: true, force: true });
        continue;
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
  }
  try {
    const cc = process.env.CC || 'cc';
    const cxx = process.env.CXX || 'c++';
    const cflags = pkgFlags('--cflags');
    const libs = pkgFlags('--libs');
    const objs: string[] = [];
    let needLink = !existsSync(outBin);
    const binMtime = needLink ? 0 : statSync(outBin).mtimeMs;
    const hdrMtime = Math.max(
      newestHeaderMtime(join(root, 'include')),
      newestHeaderMtime(join(root, 'generated')),
      statSync(join(root, 'tools/nano-tls-identity.hpp')).mtimeMs,
    );

    const compiling: Promise<void>[] = [];
    for (const rel of coreUnits) {
      const src = join(root, rel);
      const obj = join(outDir, `${rel.replaceAll('/', '_')}.o`);
      objs.push(obj);
      const srcMtime = Math.max(statSync(src).mtimeMs, hdrMtime);
      const objStale = !existsSync(obj) || statSync(obj).mtimeMs < srcMtime;
      if (objStale || statSync(obj).mtimeMs > binMtime) {
        if (objStale) {
          const isC = rel.endsWith('.c');
          const objTmp = `${obj}.${process.pid}.tmp`;
          const args = [
            isC ? '-std=c99' : '-std=c++23',
            isC ? '-Os' : '-O2',
            '-pthread',
            '-DHAUS_DRV_ALL',
            ...(compact ? ['-DHAUS_EMBEDDED_COMPACT'] : []),
            `-I${join(root, 'include')}`,
            `-I${join(root, 'generated')}`,
            '-isystem',
            join(root, 'vendor'),
            '-isystem',
            join(root, 'vendor/pqca'),
            ...(isC ? [] : cflags),
            '-c',
            src,
            '-o',
            objTmp,
          ];
          compiling.push(
            compile(isC ? cc : cxx, args).then((compiled) => {
              if (compiled) return renameSync(objTmp, obj);
              rmSync(objTmp, { force: true });
              throw new Error(`Failed compiling ${rel}`);
            }),
          );
        }
        needLink = true;
      }
    }
    // Every compiler has to end before the lock is let go, also when one of them failed.
    const failed = (await Promise.allSettled(compiling)).find(
      (result) => result.status === 'rejected',
    );
    if (failed) throw failed.reason;

    if (needLink) {
      const binTmp = `${outBin}.${process.pid}.tmp`;
      const r = spawnSync(cxx, ['-std=c++23', '-pthread', ...objs, ...libs, '-o', binTmp], {
        encoding: 'utf8',
      });
      if (r.status !== 0) {
        rmSync(binTmp, { force: true });
        throw new Error(`Failed linking nano-tls-server:\n${r.stderr}`);
      }
      renameSync(binTmp, outBin);
    }
    return outBin;
  } finally {
    rmSync(lockDir, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(await ensureNanoTlsServerBinary());
}
