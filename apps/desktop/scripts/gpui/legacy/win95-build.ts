/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

/**
 * Builds `haus-desktop-win95.exe` targeting stock Windows 95 RTM (4.00.950 / i586).
 *
 * Supports optional `rust9x` toolchain (`HAUS_WIN95_TOOLCHAIN=rust9x`) or defaults
 * to our self-contained `i586-haus-win95-windows-msvc.json` + `-Z build-std=std,panic_abort`
 * linked strictly against `crtdll.dll` + Win95 RTM system DLLs (zero `msvcrt.dll`,
 * zero `ws2_32.dll`, zero `W`-APIs, zero `cmov*` / `SSE` / `SSE2`).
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
import { kgxLegacyPaths } from './kgx.js';

function detectRust9xToolchain(): string | null {
  if (process.env.HAUS_WIN95_TOOLCHAIN === 'standard') return null;
  const probe = spawnSync('rustup', ['toolchain', 'list'], { encoding: 'utf8' });
  if (probe.status !== 0) return null;
  const line = probe.stdout.split(/\r?\n/).find((l) => l.toLowerCase().includes('rust9x'));
  if (!line) return null;
  if (process.env.HAUS_WIN95_TOOLCHAIN === 'rust9x') {
    return line.replace(/\s+\(default\)$/i, '').trim();
  }
  return null;
}

function patchStdRandomWin95(orig: string, srcPath: string): string {
  const needle = 'c::ProcessPrng(bytes.as_mut_ptr(), bytes.len())';
  if (!orig.includes(needle)) {
    throw new Error(`Unexpected std random/windows.rs format at ${srcPath}`);
  }
  return [
    'use crate::sync::atomic::{AtomicU64, Ordering};',
    '',
    '#[link(name = "kernel32")]',
    'unsafe extern "system" {',
    '    fn LoadLibraryA(name: *const u8) -> *mut core::ffi::c_void;',
    '    fn GetProcAddress(module: *mut core::ffi::c_void, name: *const u8) -> *mut core::ffi::c_void;',
    '    fn GetTickCount() -> u32;',
    '    fn GetCurrentProcessId() -> u32;',
    '    fn GetCurrentThreadId() -> u32;',
    '    fn QueryPerformanceCounter(out: *mut i64) -> i32;',
    '}',
    '',
    'static STATE: AtomicU64 = AtomicU64::new(0x9E37_79B9_7F4A_7C15);',
    '',
    '#[inline]',
    'fn splitmix64(x: &mut u64) -> u64 {',
    '    *x = x.wrapping_add(0x9E37_79B9_7F4A_7C15);',
    '    let mut z = *x;',
    '    z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);',
    '    z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);',
    '    z ^ (z >> 31)',
    '}',
    '',
    'fn try_crypt_gen_random(bytes: &mut [u8]) -> bool {',
    '    type AcqFn = unsafe extern "system" fn(*mut usize, *const u8, *const u8, u32, u32) -> i32;',
    '    type GenFn = unsafe extern "system" fn(usize, u32, *mut u8) -> i32;',
    '    type RelFn = unsafe extern "system" fn(usize, u32) -> i32;',
    '    unsafe {',
    '        let adv = LoadLibraryA(b"advapi32.dll\\0".as_ptr());',
    '        if adv.is_null() { return false; }',
    '        let acq_p = GetProcAddress(adv, b"CryptAcquireContextA\\0".as_ptr());',
    '        let gen_p = GetProcAddress(adv, b"CryptGenRandom\\0".as_ptr());',
    '        let rel_p = GetProcAddress(adv, b"CryptReleaseContext\\0".as_ptr());',
    '        if acq_p.is_null() || gen_p.is_null() { return false; }',
    '        let acq: AcqFn = core::mem::transmute(acq_p);',
    '        let gen_fn: GenFn = core::mem::transmute(gen_p);',
    '        let mut prov: usize = 0;',
    '        let ok = acq(&mut prov, core::ptr::null(), core::ptr::null(), 1, 0xF000_0000) != 0',
    '            || acq(&mut prov, core::ptr::null(), core::ptr::null(), 1, 0) != 0;',
    '        if !ok || prov == 0 { return false; }',
    '        let filled = gen_fn(prov, bytes.len() as u32, bytes.as_mut_ptr()) != 0;',
    '        if !rel_p.is_null() {',
    '            let rel: RelFn = core::mem::transmute(rel_p);',
    '            let _ = rel(prov, 0);',
    '        }',
    '        filled',
    '    }',
    '}',
    '',
    '#[inline]',
    'pub fn fill_bytes(bytes: &mut [u8]) {',
    '    if bytes.is_empty() || try_crypt_gen_random(bytes) { return; }',
    '    let mut qpc: i64 = 0;',
    '    unsafe { let _ = QueryPerformanceCounter(&mut qpc); }',
    '    let tick = unsafe { GetTickCount() } as u64;',
    '    let ids = ((unsafe { GetCurrentProcessId() } as u64) << 32) | (unsafe { GetCurrentThreadId() } as u64);',
    '    let addr = bytes.as_ptr() as usize as u64;',
    '    let mut seed = STATE.fetch_add(0x9E37_79B9_7F4A_7C15, Ordering::Relaxed)',
    '        ^ (qpc as u64).rotate_left(17) ^ (tick << 29) ^ ids ^ addr;',
    '    for chunk in bytes.chunks_mut(8) {',
    '        let mut q2: i64 = 0;',
    '        unsafe { let _ = QueryPerformanceCounter(&mut q2); }',
    '        seed ^= (q2 as u64).wrapping_mul(0x94D0_49BB_1331_11EB);',
    '        let v = splitmix64(&mut seed).to_le_bytes();',
    '        chunk.copy_from_slice(&v[..chunk.len()]);',
    '    }',
    '    STATE.fetch_xor(seed, Ordering::Relaxed);',
    '}',
    '',
  ].join('\n');
}

function patchStdPalCRawDylib(orig: string, srcPath: string): string {
  const needle = 'kind = "raw-dylib",';
  if (!orig.includes(needle)) {
    throw new Error(`Unexpected std pal/windows/c.rs format at ${srcPath}`);
  }
  return orig
    .replace(
      /link\(\r?\n\s*name = "api-ms-win-core-synch-l1-2-0",\r?\n\s*kind = "raw-dylib",\r?\n\s*import_name_type = "undecorated"\r?\n\s*\)/g,
      'link(name = "kernel32")',
    )
    .replace(
      'link(name = "api-ms-win-core-synch-l1-2-0", kind = "raw-dylib")',
      'link(name = "kernel32")',
    )
    .replaceAll('"ws2_32.dll"', '"wsock32.dll"');
}

function patchStdWindowsSysWin95(orig: string, srcPath: string): string {
  if (!orig.includes('"ws2_32.dll"')) {
    throw new Error(`Unexpected std pal/windows/c/windows_sys.rs format at ${srcPath}`);
  }
  return orig.replaceAll('"ws2_32.dll"', '"wsock32.dll"');
}

function patchStdStdioWin95(orig: string, srcPath: string): string {
  const getHandleNeedle = `    if handle == c::INVALID_HANDLE_VALUE {
        Err(io::Error::last_os_error())
    } else if handle.is_null() {`;
  const ebadfNeedle = `pub fn is_ebadf(err: &io::Error) -> bool {
    err.raw_os_error() == Some(c::ERROR_INVALID_HANDLE as i32)
}`;
  if (!orig.includes(getHandleNeedle) || !orig.includes(ebadfNeedle)) {
    throw new Error(`Unexpected std sys/stdio/windows.rs format at ${srcPath}`);
  }
  // Stock Win95/98/ME GUI apps (/SUBSYSTEM:WINDOWS) return INVALID_HANDLE_VALUE with
  // GetLastError()==0 from GetStdHandle (instead of NT's NULL), which made eprintln!/println!
  // panic with "failed printing to stderr: The operation completed successfully. (os error 0)".
  return orig
    .replace(
      getHandleNeedle,
      `    if handle == c::INVALID_HANDLE_VALUE || handle.is_null() {
        Err(io::Error::from_raw_os_error(c::ERROR_INVALID_HANDLE as i32))
    } else if false {`,
    )
    .replace(
      ebadfNeedle,
      `pub fn is_ebadf(err: &io::Error) -> bool {
    matches!(err.raw_os_error(), Some(0) | Some(6))
}`,
    )
    .replaceAll('c::WC_ERR_INVALID_CHARS', '0');
}

function main(): void {
  const scriptDir = import.meta.dirname;
  const desktopRoot = resolve(scriptDir, '../../..');
  const repoRoot = resolve(desktopRoot, '../..');
  const legacyDir = kgxLegacyPaths(repoRoot).hostLegacy;
  const skipBundle = process.argv.includes('--skip-bundle');

  const { envPath, realCargo, realRustc, rustSysroot } = resolveRustToolchainEnv(repoRoot);

  if (!skipBundle) {
    const buildRes = spawnSync('bun', [resolve(scriptDir, 'build.ts')], {
      cwd: desktopRoot,
      stdio: 'inherit',
      env: { ...process.env, PATH: envPath },
    });
    if (buildRes.status !== 0) {
      throw new Error('Failed to build legacy JS bundle for Windows 95 target.');
    }
  }

  const bundleGz = resolve(desktopRoot, 'out/gpui-legacy/haus-legacy-bundle.js.gz');
  const linkerWrapper =
    process.platform === 'win32'
      ? resolve(legacyDir, 'tools/xp-link.cmd')
      : resolve(legacyDir, 'tools/xp-link.mjs');

  const rust9xToolchain = detectRust9xToolchain();
  const useGnu = process.env.HAUS_WIN95_ABI === 'gnu';
  const targetSpec = rust9xToolchain
    ? useGnu
      ? 'i586-rust9x-windows-gnu'
      : 'i586-rust9x-windows-msvc'
    : resolve(
        legacyDir,
        useGnu
          ? 'targets/i586-haus-win95-windows-gnu.json'
          : 'targets/i586-haus-win95-windows-msvc.json',
      );
  const targetIdent = rust9xToolchain
    ? useGnu
      ? 'i586_rust9x_windows_gnu'
      : 'i586_rust9x_windows_msvc'
    : useGnu
      ? 'i586_haus_win95_windows_gnu'
      : 'i586_haus_win95_windows_msvc';
  const targetTripleDir = rust9xToolchain
    ? useGnu
      ? 'i586-rust9x-windows-gnu'
      : 'i586-rust9x-windows-msvc'
    : useGnu
      ? 'i586-haus-win95-windows-gnu'
      : 'i586-haus-win95-windows-msvc';

  const baseRustflags = '-C relocation-model=static --cfg=windows_slim_errors';
  const cargoEnv: NodeJS.ProcessEnv = {
    ...process.env,
    PATH: envPath,
    AWS_LC_SYS_NO_ASM: '1',
    CARGO_CFG_HTTPARSE_DISABLE_SIMD: '1',
    HAUS_LEGACY_BUNDLE_GZ: bundleGz,
    [`CARGO_TARGET_${targetIdent.toUpperCase()}_LINKER`]: linkerWrapper,
    [`CARGO_TARGET_${targetIdent.toUpperCase()}_RUSTFLAGS`]: baseRustflags,
  };

  if (!rust9xToolchain) {
    const win95Sysroot = stagePatchedSysroot(
      resolve(repoRoot, '.cache/win95-sysroot'),
      rustSysroot,
      [
        {
          relPath: 'lib/rustlib/src/rust/library/std_detect/src/detect/mod.rs',
          apply: patchStdDetectCheckFor,
        },
        {
          relPath: 'lib/rustlib/src/rust/library/std/src/sys/random/windows.rs',
          apply: patchStdRandomWin95,
        },
        {
          relPath: 'lib/rustlib/src/rust/library/std/src/sys/pal/windows/c.rs',
          apply: patchStdPalCRawDylib,
        },
        {
          relPath: 'lib/rustlib/src/rust/library/std/src/sys/pal/windows/c/windows_sys.rs',
          apply: patchStdWindowsSysWin95,
        },
        {
          relPath: 'lib/rustlib/src/rust/library/std/src/sys/stdio/windows.rs',
          apply: patchStdStdioWin95,
        },
      ],
    );
    const rustcWrapper = resolveRustcWrapper(repoRoot, scriptDir, realRustc, envPath);
    cargoEnv.RUSTC_BOOTSTRAP = '1';
    cargoEnv.RUSTC = rustcWrapper;
    cargoEnv.HAUS_REAL_RUSTC = realRustc;
    cargoEnv.HAUS_WIN2K_RUSTC_MJS = resolve(scriptDir, 'win2k-rustc.mjs');
    cargoEnv.HAUS_LEGACY_SYSROOT = win95Sysroot;
    cargoEnv.HAUS_WIN95_SYSROOT = win95Sysroot;
  } else {
    cargoEnv.RUSTUP_TOOLCHAIN = rust9xToolchain;
  }

  if (process.platform === 'win32') {
    configureWindowsHostLlvmEnv(cargoEnv, repoRoot, rustSysroot, targetIdent, 'win95', useGnu);
  } else {
    configureXwinClangEnv(cargoEnv, repoRoot, rustSysroot, targetIdent, baseRustflags, 'win95');
  }

  const cargoArgs = [
    'build',
    '--manifest-path',
    resolve(legacyDir, 'Cargo.toml'),
    '--target',
    targetSpec,
    '--profile',
    'release-win95',
    '--no-default-features',
    '--features',
    'target-win95',
    '--bin',
    'haus-desktop-win95',
    ...(rust9xToolchain ? [] : ['-Z', 'json-target-spec', '-Z', 'build-std=std,panic_abort']),
  ];

  const cargoCmd = rust9xToolchain ? 'cargo' : realCargo;
  const cargoRes = spawnSync(cargoCmd, cargoArgs, {
    cwd: repoRoot,
    stdio: 'inherit',
    env: cargoEnv,
  });
  if (cargoRes.status !== 0) {
    throw new Error(`cargo build for ${targetTripleDir} failed (exit ${cargoRes.status}).`);
  }

  const builtExe = resolve(
    legacyDir,
    `target/${targetTripleDir}/release-win95/haus-desktop-win95.exe`,
  );
  if (!existsSync(builtExe)) {
    throw new Error(`Expected built Windows 95 executable not found at ${builtExe}`);
  }
  const stagedExe = resolve(desktopRoot, 'out/gpui-legacy/haus-desktop-win95.exe');
  mkdirSync(dirname(stagedExe), { recursive: true });
  copyFileSync(builtExe, stagedExe);
  console.log(`Built Windows 95 RTM (i586) executable: ${stagedExe}`);
}

main();
