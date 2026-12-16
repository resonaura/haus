/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/**
 * Builds the zero-dependency Node-API v8 C++23 addon for the current host platform & arch:
 *   build/<platform>-<arch>/haus_native.node  (canonical arch-qualified output)
 *   build/haus_native.node                    (convenience mirror for direct callers)
 * Supports macOS ARM64/x64, Linux x64/ARM64, and Windows x64/ARM64 (MSVC or Clang/GCC).
 */

import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const bindingDir = dirname(fileURLToPath(import.meta.url));
const nativeRoot = resolve(bindingDir, '../..');
const archTag = `${process.platform}-${process.arch}`;
const outDir = join(bindingDir, 'build', archTag);
const outFile = join(outDir, 'haus_native.node');
const legacyFile = join(bindingDir, 'build', 'haus_native.node');

function findNodeInclude(): string {
  const ver = process.version.replace(/^v/, '');
  const localAppData = process.env.LOCALAPPDATA;
  const candidates = [
    process.env.NODE_INCLUDE,
    resolve(process.execPath, '../../include/node'),
    resolve(process.execPath, '../include/node'),
    resolve(process.execPath, '../../include'),
    localAppData ? join(localAppData, 'node-gyp/Cache', ver, 'include/node') : undefined,
  ].filter((p): p is string => Boolean(p));
  for (const dir of candidates) {
    if (existsSync(join(dir, 'node_api.h'))) return dir;
  }
  console.error(`build: node_api.h not found (checked ${candidates.join(', ')})`);
  process.exit(1);
}

function findNodeLib(): string | undefined {
  const ver = process.version.replace(/^v/, '');
  const localAppData = process.env.LOCALAPPDATA;
  const candidates = [
    process.env.NODE_LIB,
    resolve(process.execPath, '../node.lib'),
    localAppData ? join(localAppData, 'node-gyp/Cache', ver, process.arch, 'node.lib') : undefined,
  ].filter((p): p is string => Boolean(p));
  return candidates.find((p) => existsSync(p));
}

const nodeInclude = findNodeInclude();
mkdirSync(outDir, { recursive: true });

const sources = [
  join(bindingDir, 'addon.cpp'),
  join(nativeRoot, 'src/camera/camera.cpp'),
  join(nativeRoot, 'src/clock/clock.cpp'),
  join(nativeRoot, 'src/diag/diag.cpp'),
  join(nativeRoot, 'src/mdns/mdns.cpp'),
  join(nativeRoot, 'src/policy/policy.cpp'),
  join(nativeRoot, 'src/pool/pool.cpp'),
  join(nativeRoot, 'src/recovery/recovery.cpp'),
  join(nativeRoot, 'src/http/http.cpp'),
  process.platform === 'win32'
    ? join(nativeRoot, 'platform/win32/net.cpp')
    : join(nativeRoot, 'platform/posix/net.cpp'),
];

const isWin = process.platform === 'win32';
const cxx = process.env.CXX ?? (isWin ? 'cl.exe' : 'c++');
const isMsvc = isWin && /(^|[\\/])cl(\.exe)?$/i.test(cxx);

let argv: string[];
let objDir: string | undefined;
if (isMsvc) {
  const nodeLib = findNodeLib();
  objDir = mkdtempSync(join(tmpdir(), 'haus-native-obj-'));
  argv = [
    '/nologo',
    '/std:c++latest',
    '/Zc:__cplusplus',
    '/O2',
    '/LD',
    '/EHsc',
    '/W4',
    '/DNAPI_VERSION=8',
    '/DNOMINMAX',
    `/Fo${objDir}\\`,
    `/I${nodeInclude}`,
    `/I${join(nativeRoot, 'include')}`,
    `/I${join(nativeRoot, 'generated')}`,
    ...sources,
    `/Fe:${outFile}`,
    '/link',
    ...(nodeLib ? [nodeLib] : []),
    'ws2_32.lib',
  ];
} else {
  const sharedFlags =
    process.platform === 'darwin'
      ? ['-bundle', '-undefined', 'dynamic_lookup']
      : isWin
        ? ['-shared', '-lws2_32']
        : ['-shared', '-fPIC'];
  argv = [
    '-std=c++23',
    '-O2',
    ...(isWin ? [] : ['-fPIC']),
    '-Wall',
    '-Wextra',
    '-Werror',
    '-DNAPI_VERSION=8',
    `-I${nodeInclude}`,
    `-I${join(nativeRoot, 'include')}`,
    `-I${join(nativeRoot, 'generated')}`,
    ...sources,
    ...sharedFlags,
    '-o',
    outFile,
  ];
}

try {
  const res = spawnSync(cxx, argv, { stdio: 'inherit' });
  if (res.status !== 0) {
    console.error(`build: ${cxx} failed (${res.status ?? res.signal})`);
    process.exit(res.status ?? 1);
  }
} finally {
  if (objDir) rmSync(objDir, { recursive: true, force: true });
}
copyFileSync(outFile, legacyFile);
console.log(`built ${outFile} (${archTag}, Node ${process.version})`);
