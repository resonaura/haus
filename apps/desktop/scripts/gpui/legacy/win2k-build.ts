/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

/**
 * Builds `haus-desktop-win2k.exe` targeting Windows 2000 SP4 (`i586`, no SSE/SSE2).
 */

import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import {
  configureWindowsHostLlvmEnv,
  configureXwinClangEnv,
  patchStdDetectCheckFor,
  resolveRustcWrapper,
  resolveRustToolchainEnv,
  stagePatchedSysroot,
} from './cross-env.js';

function main(): void {
  const scriptDir = import.meta.dirname;
  const desktopRoot = resolve(scriptDir, '../../..');
  const repoRoot = resolve(desktopRoot, '../..');
  const legacyDir = resolve(repoRoot, 'packages/gpui/vendor/gpuix/packages/host-legacy');
  const targetJson = resolve(legacyDir, 'targets/i586-haus-windows-msvc.json');
  const skipBundle = process.argv.includes('--skip-bundle');

  const { envPath, realCargo, realRustc, rustSysroot } = resolveRustToolchainEnv(repoRoot);

  if (!skipBundle) {
    const buildRes = spawnSync('bun', [resolve(scriptDir, 'build.ts')], {
      cwd: desktopRoot,
      stdio: 'inherit',
      env: { ...process.env, PATH: envPath },
    });
    if (buildRes.status !== 0) {
      throw new Error('Failed to build legacy JS bundle for Windows 2000 target.');
    }
  }

  const bundleGz = resolve(desktopRoot, 'out/gpui-legacy/haus-legacy-bundle.js.gz');
  const linkerWrapper =
    process.platform === 'win32'
      ? resolve(legacyDir, 'tools/xp-link.cmd')
      : resolve(legacyDir, 'tools/xp-link.mjs');

  const win2kSysroot = stagePatchedSysroot(resolve(repoRoot, '.cache/win2k-sysroot'), rustSysroot, [
    {
      relPath: 'lib/rustlib/src/rust/library/std_detect/src/detect/mod.rs',
      apply: patchStdDetectCheckFor,
    },
  ]);

  const rustcWrapper = resolveRustcWrapper(repoRoot, scriptDir, realRustc, envPath);

  const baseRustflags = '-C target-feature=+crt-static -C relocation-model=static';
  const cargoEnv: NodeJS.ProcessEnv = {
    ...process.env,
    PATH: envPath,
    RUSTC_BOOTSTRAP: '1',
    RUSTC: rustcWrapper,
    HAUS_REAL_RUSTC: realRustc,
    HAUS_WIN2K_RUSTC_MJS: resolve(scriptDir, 'win2k-rustc.mjs'),
    HAUS_LEGACY_SYSROOT: win2kSysroot,
    HAUS_WIN2K_SYSROOT: win2kSysroot,
    AWS_LC_SYS_NO_ASM: '1',
    CARGO_CFG_HTTPARSE_DISABLE_SIMD: '1',
    HAUS_LEGACY_BUNDLE_GZ: bundleGz,
    CARGO_TARGET_I586_HAUS_WINDOWS_MSVC_LINKER: linkerWrapper,
    CARGO_TARGET_I586_HAUS_WINDOWS_MSVC_RUSTFLAGS: baseRustflags,
  };

  if (process.platform === 'win32') {
    configureWindowsHostLlvmEnv(cargoEnv, repoRoot, rustSysroot, 'i586_haus_windows_msvc', 'win2k');
  } else {
    configureXwinClangEnv(
      cargoEnv,
      repoRoot,
      rustSysroot,
      'i586_haus_windows_msvc',
      baseRustflags,
      'win2k',
    );
  }

  const cargoArgs = [
    'build',
    '--manifest-path',
    resolve(legacyDir, 'Cargo.toml'),
    '--target',
    targetJson,
    '--profile',
    'release-win2k',
    '--features',
    'target-win2k',
    '--bin',
    'haus-desktop-win2k',
    '-Z',
    'json-target-spec',
    '-Z',
    'build-std=std,panic_abort',
  ];

  const cargoRes = spawnSync(realCargo, cargoArgs, {
    cwd: repoRoot,
    stdio: 'inherit',
    env: cargoEnv,
  });
  if (cargoRes.status !== 0) {
    throw new Error(`cargo build for i586-haus-windows-msvc failed (exit ${cargoRes.status}).`);
  }

  const builtExe = resolve(
    legacyDir,
    'target/i586-haus-windows-msvc/release-win2k/haus-desktop-win2k.exe',
  );
  if (!existsSync(builtExe)) {
    throw new Error(`Expected built Windows 2000 executable not found at ${builtExe}`);
  }
  const stagedExe = resolve(desktopRoot, 'out/gpui-legacy/haus-desktop-win2k.exe');
  mkdirSync(dirname(stagedExe), { recursive: true });
  copyFileSync(builtExe, stagedExe);
  console.log(`Built Windows 2000 SP4 (i586, no-SSE2) executable: ${stagedExe}`);
}

main();
