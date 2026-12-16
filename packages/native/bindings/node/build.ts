/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/**
 * Builds the zero-dependency Node-API v8 C++23 addon (`build/haus_native.node`) for the
 * current host platform (macOS ARM64/Intel, Linux x64/ARM64, Windows x64/ARM64).
 */

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const bindingDir = dirname(fileURLToPath(import.meta.url));
const nativeRoot = resolve(bindingDir, '../..');
const outDir = join(bindingDir, 'build');
const outFile = join(outDir, 'haus_native.node');
const nodeInclude = resolve(process.execPath, '../../include/node');

if (!existsSync(join(nodeInclude, 'node_api.h'))) {
  console.error(`build: node_api.h not found under ${nodeInclude}`);
  process.exit(1);
}

mkdirSync(outDir, { recursive: true });

const cxx = process.env.CXX ?? 'c++';
const sources = [
  join(bindingDir, 'addon.cpp'),
  join(nativeRoot, 'src/camera/camera.cpp'),
  join(nativeRoot, 'src/mdns/mdns.cpp'),
  join(nativeRoot, 'src/policy/policy.cpp'),
  join(nativeRoot, 'src/pool/pool.cpp'),
  join(nativeRoot, 'src/recovery/recovery.cpp'),
  join(nativeRoot, 'src/http/http.cpp'),
  ...(process.platform === 'win32' ? [] : [join(nativeRoot, 'platform/posix/net.cpp')]),
];

const sharedFlags =
  process.platform === 'darwin'
    ? ['-bundle', '-undefined', 'dynamic_lookup']
    : process.platform === 'win32'
      ? ['-shared']
      : ['-shared', '-fPIC'];

const argv = [
  '-std=c++23',
  '-O2',
  '-fPIC',
  '-Wall',
  '-Wextra',
  '-Werror',
  '-DNAPI_VERSION=8',
  `-I${nodeInclude}`,
  `-I${join(nativeRoot, 'include')}`,
  `-I${join(nativeRoot, 'generated')}`,
  ...sharedFlags,
  ...sources,
  '-o',
  outFile,
];

const res = spawnSync(cxx, argv, { stdio: 'inherit' });
if (res.status !== 0) {
  console.error(`build: ${cxx} failed (${res.status ?? res.signal})`);
  process.exit(res.status ?? 1);
}
console.log(`built ${outFile} (${process.platform}-${process.arch}, Node ${process.version})`);
