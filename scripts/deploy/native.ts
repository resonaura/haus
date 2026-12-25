/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import type { DeployTargetConfig, NativeBinaryName } from './config.ts';
import { buildSshArgs, shellQuote } from './remote.ts';

export const DEFAULT_ORT_VERSION = '1.32.0';
export const NATIVE_HASHES_CONTAINER_PATH = '/usr/local/share/haus-native-hashes.json';

export interface NativeBinarySpec {
  readonly name: NativeBinaryName;
  readonly containerBinPath: string;
  readonly sourceDirs: readonly string[];
  readonly requiresOrt: boolean;
}

export const NATIVE_BINARY_SPECS: Readonly<Record<NativeBinaryName, NativeBinarySpec>> = {
  'haus-camera-media': {
    name: 'haus-camera-media',
    containerBinPath: '/usr/local/bin/haus-camera-media',
    sourceDirs: ['packages/media/native', 'packages/kitsune/src/vendors/native/tuya/cpp'],
    requiresOrt: false,
  },
  'haus-vision-worker': {
    name: 'haus-vision-worker',
    containerBinPath: '/usr/local/bin/haus-vision-worker',
    sourceDirs: ['packages/ai/native'],
    requiresOrt: true,
  },
  'haus-icon-worker': {
    name: 'haus-icon-worker',
    containerBinPath: '/usr/local/bin/haus-icon-worker',
    // From KazumiGX; run `pnpm install` before a deployment.
    sourceDirs: ['packages/icons/node_modules/@kgx/icons/native'],
    requiresOrt: false,
  },
};

export interface NativeBuildPlanItem {
  readonly spec: NativeBinarySpec;
  readonly localSourceHash: string;
  readonly remoteSourceHash: string | null;
  readonly remoteExists: boolean;
  readonly needsBuild: boolean;
  readonly reason: string;
}

const NATIVE_SOURCE_EXTS = new Set(['.c', '.cc', '.cpp', '.cxx', '.h', '.hh', '.hpp', '.cmake']);
const NATIVE_SOURCE_NAMES = new Set(['CMakeLists.txt', 'Makefile']);
const NATIVE_SKIP_DIRS = new Set([
  'build',
  'build-media',
  'build-vision',
  'build-icons',
  'obj',
  'node_modules',
  '__pycache__',
]);

async function collectNativeSourceFiles(absDir: string): Promise<string[]> {
  const entries = await readdir(absDir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    if (entry.name.startsWith('._') || entry.name === '.DS_Store') continue;
    const full = join(absDir, entry.name);
    if (entry.isDirectory()) {
      if (NATIVE_SKIP_DIRS.has(entry.name)) continue;
      files.push(...(await collectNativeSourceFiles(full)));
    } else if (entry.isFile()) {
      if (NATIVE_SOURCE_NAMES.has(entry.name) || NATIVE_SOURCE_EXTS.has(extname(entry.name))) {
        files.push(full);
      }
    }
  }
  return files;
}

/** Computes a deterministic SHA-256 over all C++ build inputs of a native worker. */
export async function computeNativeSourceHash(
  repoRoot: string,
  spec: NativeBinarySpec,
  ortVersion = DEFAULT_ORT_VERSION,
): Promise<string> {
  const hash = createHash('sha256');
  hash.update(`spec:${spec.name}\n`);
  if (spec.requiresOrt) hash.update(`ort:${ortVersion}\n`);

  const allFiles: Array<{ rel: string; abs: string }> = [];
  for (const relDir of spec.sourceDirs) {
    const absDir = resolve(repoRoot, relDir);
    const found = await collectNativeSourceFiles(absDir);
    for (const abs of found) {
      const rel = abs.slice(resolve(repoRoot).length + 1).replaceAll('\\', '/');
      allFiles.push({ rel, abs });
    }
  }
  allFiles.sort((a, b) => a.rel.localeCompare(b.rel));

  for (const item of allFiles) {
    const content = await readFile(item.abs);
    hash.update(`file:${item.rel}:${content.byteLength}\n`);
    hash.update(content);
    hash.update('\n');
  }
  return hash.digest('hex');
}

function runSshNative(
  target: DeployTargetConfig,
  remoteCmd: string,
  stdin?: Buffer | string,
): { status: number; stdout: string; stderr: string } {
  const res = spawnSync('ssh', [...buildSshArgs(target), remoteCmd], {
    input: stdin,
    encoding: 'utf8',
    maxBuffer: 128 * 1024 * 1024,
  });
  return {
    status: res.status ?? 1,
    stdout: res.stdout ?? '',
    stderr: res.stderr ?? '',
  };
}

function requireSshNative(
  target: DeployTargetConfig,
  remoteCmd: string,
  label: string,
  stdin?: Buffer | string,
): string {
  const res = runSshNative(target, remoteCmd, stdin);
  if (res.status !== 0) {
    const detail = (res.stderr || res.stdout || `exit code ${res.status}`).trim();
    throw new Error(`[${target.name}] ${label} failed: ${detail}`);
  }
  return res.stdout;
}

export function readRemoteNativeState(
  target: DeployTargetConfig,
  specs: readonly NativeBinarySpec[],
): { readonly hashes: Record<string, string>; readonly exists: Record<string, boolean> } {
  const script = `
const fs = require('node:fs');
const input = JSON.parse(fs.readFileSync(0, 'utf8'));
let hashes = {};
try {
  const parsed = JSON.parse(fs.readFileSync(input.hashFile, 'utf8'));
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) hashes = parsed;
} catch {}
const exists = {};
for (const item of input.bins) {
  exists[item.name] = fs.existsSync(item.path);
}
process.stdout.write(JSON.stringify({ hashes, exists }));
`;
  const stdout = requireSshNative(
    target,
    `docker exec -i ${shellQuote(target.container)} node -e ${shellQuote(script)}`,
    'native state scan',
    JSON.stringify({
      hashFile: NATIVE_HASHES_CONTAINER_PATH,
      bins: specs.map((s) => ({ name: s.name, path: s.containerBinPath })),
    }),
  );
  return JSON.parse(stdout) as {
    hashes: Record<string, string>;
    exists: Record<string, boolean>;
  };
}

export async function planNativeBuilds(
  repoRoot: string,
  target: DeployTargetConfig,
  options: {
    readonly selectedNames?: readonly NativeBinaryName[];
    readonly forceRebuild?: boolean;
  } = {},
): Promise<NativeBuildPlanItem[]> {
  const names =
    options.selectedNames && options.selectedNames.length > 0
      ? options.selectedNames
      : target.nativeBinaries;
  if (names.length === 0) return [];

  const specs = names.map((name) => NATIVE_BINARY_SPECS[name]);
  const ortVersion = target.ortVersion ?? DEFAULT_ORT_VERSION;
  const remote = readRemoteNativeState(target, specs);

  const plan: NativeBuildPlanItem[] = [];
  for (const spec of specs) {
    const localSourceHash = await computeNativeSourceHash(repoRoot, spec, ortVersion);
    const remoteSourceHash = remote.hashes[spec.name] ?? null;
    const remoteExists = Boolean(remote.exists[spec.name]);
    let needsBuild = false;
    let reason = 'up-to-date';
    if (options.forceRebuild) {
      needsBuild = true;
      reason = 'forced (--rebuild-native)';
    } else if (!remoteExists) {
      needsBuild = true;
      reason = 'binary missing on Hub';
    } else if (!remoteSourceHash) {
      needsBuild = true;
      reason = 'initial source hash not recorded yet';
    } else if (remoteSourceHash !== localSourceHash) {
      needsBuild = true;
      reason = 'C++ sources changed';
    }
    plan.push({ spec, localSourceHash, remoteSourceHash, remoteExists, needsBuild, reason });
  }
  return plan;
}

function builderImageTag(ortVersion: string): string {
  return `haus-native-builder:bookworm-ort${ortVersion}`;
}

function renderBuilderDockerfile(ortVersion: string): string {
  return [
    'FROM debian:bookworm-slim',
    `ARG ORT_VERSION=${ortVersion}`,
    'RUN apt-get update && apt-get install -y --no-install-recommends build-essential cmake git ca-certificates curl libssl-dev pkg-config \\',
    '    && rm -rf /var/lib/apt/lists/*',
    'RUN ARCH="$(uname -m)" \\',
    '    && ORT_ARCH="$(case "$ARCH" in aarch64|arm64) echo linux-aarch64 ;; *) echo linux-x64 ;; esac)" \\',
    '    && curl -fsSL "https://github.com/microsoft/onnxruntime/releases/download/v${ORT_VERSION}/onnxruntime-${ORT_ARCH}-${ORT_VERSION}.tgz" -o /tmp/ort.tgz \\',
    '    && mkdir -p /opt/onnxruntime \\',
    '    && tar -xzf /tmp/ort.tgz -C /opt/onnxruntime --strip-components=1 \\',
    '    && rm -f /tmp/ort.tgz',
    'WORKDIR /src',
    '',
  ].join('\n');
}

function ensureRemoteNativeBuilderImage(target: DeployTargetConfig, ortVersion: string): string {
  const image = builderImageTag(ortVersion);
  const exists = runSshNative(target, `docker image inspect ${shellQuote(image)} >/dev/null 2>&1`);
  if (exists.status === 0) return image;

  console.log(
    `    [native] building cached Docker C++ builder image ${image} on ${target.name}...`,
  );
  const dockerfile = renderBuilderDockerfile(ortVersion);
  requireSshNative(
    target,
    `docker build -t ${shellQuote(image)} -`,
    'build native Docker builder image',
    dockerfile,
  );
  return image;
}

const PARALLEL_JOBS_SH =
  'JOBS=$(nproc); MEM_KB=$(awk "/MemTotal/{print \\$2}" /proc/meminfo); MAX_JOBS=2; if [ "${MEM_KB:-0}" -ge 7000000 ]; then MAX_JOBS=4; fi; if [ "$JOBS" -gt "$MAX_JOBS" ]; then JOBS=$MAX_JOBS; fi';

function buildCommandsForSpec(spec: NativeBinarySpec): {
  readonly buildCmd: string;
  readonly outRelPath: string;
} {
  switch (spec.name) {
    case 'haus-camera-media':
      return {
        buildCmd: [
          PARALLEL_JOBS_SH,
          'cmake -S /src/packages/media/native -B /build/media -DCMAKE_BUILD_TYPE=Release -DOPENSSL_ROOT_DIR=/usr -DKITSUNE_NATIVE_DIR=/src/packages/kitsune/src/vendors/native/tuya/cpp',
          'cmake --build /build/media --parallel "$JOBS"',
          'ctest --test-dir /build/media -L haus --output-on-failure',
        ].join(' && '),
        outRelPath: '/build/media/haus-camera-media',
      };
    case 'haus-vision-worker':
      return {
        buildCmd: [
          PARALLEL_JOBS_SH,
          'HAUS_ORT_DIR=/opt/onnxruntime cmake -S /src/packages/ai/native -B /build/vision -DCMAKE_BUILD_TYPE=Release',
          'cmake --build /build/vision --target haus-vision-worker haus-vision-test --parallel "$JOBS"',
          '/build/vision/haus-vision-test',
        ].join(' && '),
        outRelPath: '/build/vision/haus-vision-worker',
      };
    case 'haus-icon-worker':
      return {
        buildCmd: [
          PARALLEL_JOBS_SH,
          'cmake -S /src/packages/icons/node_modules/@kgx/icons/native -B /build/kgx-icons -DCMAKE_BUILD_TYPE=Release',
          'cmake --build /build/kgx-icons --target kgx-icon-worker --parallel "$JOBS"',
        ].join(' && '),
        outRelPath: '/build/kgx-icons/kgx-icon-worker',
      };
  }
}

export interface CompiledNativeBinary {
  readonly item: NativeBuildPlanItem;
  readonly hostBinPath: string;
  readonly builderImage: string;
  readonly ortVersion: string;
}

/**
 * Compiles and unit-tests changed C++ native workers inside a cached Debian Bookworm builder
 * container on the target host without mutating the running Hub container yet.
 */
export function compileAndTestNativeBinaries(
  repoRoot: string,
  target: DeployTargetConfig,
  items: readonly NativeBuildPlanItem[],
): CompiledNativeBinary[] {
  const toBuild = items.filter((i) => i.needsBuild);
  if (toBuild.length === 0) return [];

  const ortVersion = target.ortVersion ?? DEFAULT_ORT_VERSION;
  const builderImage = ensureRemoteNativeBuilderImage(target, ortVersion);

  const uniqueDirs = [...new Set(toBuild.flatMap((i) => i.spec.sourceDirs))];
  const tarArgs = [
    '-czf',
    '-',
    '--exclude=obj',
    '--exclude=build',
    '--exclude=build-*',
    '--exclude=._*',
    '--exclude=.DS_Store',
    '-C',
    repoRoot,
    ...uniqueDirs,
  ];
  const tarRes = spawnSync('tar', tarArgs, {
    env: { ...process.env, COPYFILE_DISABLE: '1' },
    maxBuffer: 64 * 1024 * 1024,
  });
  if (tarRes.status !== 0) {
    throw new Error(`Local native source tar failed: ${tarRes.stderr.toString('utf8')}`);
  }

  const remoteWorkRoot = `/tmp/haus-native-work-${target.name}`;
  const remoteSrcDir = `${remoteWorkRoot}/src`;
  const remoteBuildDir = `${remoteWorkRoot}/build`;
  requireSshNative(
    target,
    `rm -rf ${shellQuote(remoteSrcDir)} && mkdir -p ${shellQuote(remoteSrcDir)} ${shellQuote(remoteBuildDir)} && tar -xzf - --no-same-owner -C ${shellQuote(remoteSrcDir)}`,
    'upload native C++ sources',
    tarRes.stdout,
  );

  const compiled: CompiledNativeBinary[] = [];
  for (const item of toBuild) {
    const { buildCmd, outRelPath } = buildCommandsForSpec(item.spec);
    console.log(`    [native] compiling & testing ${item.spec.name} on ${target.name}...`);
    requireSshNative(
      target,
      `docker run --rm -v ${shellQuote(`${remoteSrcDir}:/src:ro`)} -v ${shellQuote(`${remoteBuildDir}:/build`)} ${shellQuote(builderImage)} sh -c ${shellQuote(buildCmd)}`,
      `compile ${item.spec.name}`,
    );
    compiled.push({
      item,
      hostBinPath: `${remoteBuildDir}${outRelPath.slice('/build'.length)}`,
      builderImage,
      ortVersion,
    });
  }
  return compiled;
}

/**
 * Atomically installs pre-compiled native C++ binaries into the Hub container,
 * syncs libonnxruntime if needed, and records updated source hashes.
 */
export function installNativeBinaries(
  target: DeployTargetConfig,
  compiled: readonly CompiledNativeBinary[],
): void {
  if (compiled.length === 0) return;

  let needsOrtSync = false;
  for (const entry of compiled) {
    const { item, hostBinPath } = entry;
    const tmpTarget = `${item.spec.containerBinPath}.haus-tmp`;
    requireSshNative(
      target,
      [
        `docker cp ${shellQuote(hostBinPath)} ${shellQuote(`${target.container}:${tmpTarget}`)}`,
        `docker exec -u 0 ${shellQuote(target.container)} sh -c ${shellQuote(
          `chmod 755 ${tmpTarget} && mv -f ${tmpTarget} ${item.spec.containerBinPath}`,
        )}`,
      ].join(' && '),
      `install ${item.spec.name}`,
    );
    if (item.spec.requiresOrt) needsOrtSync = true;
  }

  if (needsOrtSync) {
    const { builderImage, ortVersion } = compiled[0];
    const hasOrt = runSshNative(
      target,
      `docker exec ${shellQuote(target.container)} sh -c ${shellQuote(`test -f /usr/local/lib/libonnxruntime.so.${ortVersion}`)}`,
    );
    if (hasOrt.status !== 0) {
      console.log(`    [native] syncing libonnxruntime ${ortVersion} into ${target.container}...`);
      requireSshNative(
        target,
        `docker run --rm ${shellQuote(builderImage)} tar -cf - -C /opt/onnxruntime/lib . | docker exec -u 0 -i ${shellQuote(target.container)} sh -c 'tar -xf - -C /usr/local/lib && ldconfig'`,
        'sync libonnxruntime',
      );
    }
  }

  const updateScript = `
const fs = require('node:fs');
const path = require('node:path');
const input = JSON.parse(fs.readFileSync(0, 'utf8'));
let current = {};
try {
  const parsed = JSON.parse(fs.readFileSync(input.hashFile, 'utf8'));
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) current = parsed;
} catch {}
Object.assign(current, input.updates);
fs.mkdirSync(path.dirname(input.hashFile), { recursive: true });
const tmp = input.hashFile + '.haus-tmp';
fs.writeFileSync(tmp, JSON.stringify(current, null, 2) + '\\n', 'utf8');
fs.renameSync(tmp, input.hashFile);
`;
  const updates = Object.fromEntries(
    compiled.map((entry) => [entry.item.spec.name, entry.item.localSourceHash]),
  );
  requireSshNative(
    target,
    `docker exec -u 0 -i ${shellQuote(target.container)} node -e ${shellQuote(updateScript)}`,
    'record native source hashes',
    JSON.stringify({ hashFile: NATIVE_HASHES_CONTAINER_PATH, updates }),
  );
}
