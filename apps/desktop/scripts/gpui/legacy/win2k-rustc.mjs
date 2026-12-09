#!/usr/bin/env node
/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';

function getArgValue(args, flag) {
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === flag && i + 1 < args.length) return args[i + 1];
    if (args[i].startsWith(`${flag}=`)) return args[i].slice(flag.length + 1);
  }
  return null;
}

function stageFearlessSimdNoSimd(sysrootDir, origLibRs) {
  const srcDir = dirname(origLibRs);
  const crateRoot = dirname(srcDir);
  const stagedRoot = join(sysrootDir, 'win2k-crates', 'fearless_simd');
  const stagedSrc = join(stagedRoot, 'src');
  const stagedLibRs = join(stagedSrc, 'lib.rs');

  const orig = readFileSync(origLibRs, 'utf8');
  const needle =
    '        #[cfg(all(feature = "std", any(target_arch = "x86", target_arch = "x86_64")))]\n        {\n            *X86_LEVEL.0\n        }';
  const needleCrlf = needle.replace(/\n/g, '\r\n');
  const replacement =
    '        #[cfg(all(feature = "std", any(target_arch = "x86", target_arch = "x86_64")))]\n        {\n            Self::Fallback(Fallback::new())\n        }';

  let patched;
  if (orig.includes(needle)) {
    patched = orig.replace(needle, replacement);
  } else if (orig.includes(needleCrlf)) {
    patched = orig.replace(needleCrlf, replacement);
  } else {
    throw new Error(`Unexpected fearless_simd lib.rs format at ${origLibRs}`);
  }

  if (existsSync(stagedLibRs) && readFileSync(stagedLibRs, 'utf8') === patched) {
    return stagedLibRs;
  }

  rmSync(stagedRoot, { recursive: true, force: true });
  mkdirSync(stagedSrc, { recursive: true });
  for (const entry of readdirSync(crateRoot)) {
    if (entry === 'src') continue;
    const target = join(crateRoot, entry);
    const isDir = lstatSync(target).isDirectory();
    if (process.platform === 'win32' && !isDir) {
      copyFileSync(target, join(stagedRoot, entry));
    } else {
      const linkType = isDir ? (process.platform === 'win32' ? 'junction' : 'dir') : 'file';
      symlinkSync(target, join(stagedRoot, entry), linkType);
    }
  }
  for (const entry of readdirSync(srcDir)) {
    if (entry === 'lib.rs') continue;
    const target = join(srcDir, entry);
    const isDir = lstatSync(target).isDirectory();
    if (process.platform === 'win32' && !isDir) {
      copyFileSync(target, join(stagedSrc, entry));
    } else {
      const linkType = isDir ? (process.platform === 'win32' ? 'junction' : 'dir') : 'file';
      symlinkSync(target, join(stagedSrc, entry), linkType);
    }
  }
  writeFileSync(stagedLibRs, patched, 'utf8');
  return stagedLibRs;
}

const args = process.argv.slice(2);
const overrideSysroot = process.env.HAUS_LEGACY_SYSROOT || process.env.HAUS_WIN2K_SYSROOT;

let forwardedArgs =
  overrideSysroot && !args.includes('--sysroot') && !args.includes('-vV')
    ? ['--sysroot', overrideSysroot, ...args]
    : [...args];

const crateName = getArgValue(args, '--crate-name');
const targetArg = getArgValue(args, '--target') || '';
const isWin2kTarget =
  targetArg.includes('i586-haus-windows-msvc') ||
  targetArg.includes('i586-haus-win95-windows-msvc') ||
  targetArg.includes('i586-haus-win95-windows-gnu');

if (overrideSysroot && isWin2kTarget && crateName === 'fearless_simd') {
  const rsIdx = forwardedArgs.findIndex((a) =>
    /fearless_simd[^/\\]*[/\\]src[/\\]lib\.rs$/i.test(a),
  );
  if (rsIdx !== -1) {
    forwardedArgs[rsIdx] = stageFearlessSimdNoSimd(overrideSysroot, forwardedArgs[rsIdx]);
  }
  forwardedArgs.push(
    '--cfg',
    'disable_dispatch_avx512',
    '--cfg',
    'disable_dispatch_avx2',
    '--cfg',
    'disable_dispatch_sse4_2',
    '--cfg',
    'disable_dispatch_sse2',
  );
} else if (isWin2kTarget && crateName === 'filtra_kernels') {
  forwardedArgs.push(
    '--cfg',
    'disable_dispatch_avx512',
    '--cfg',
    'disable_dispatch_avx2',
    '--cfg',
    'disable_dispatch_sse4_2',
    '--cfg',
    'disable_dispatch_sse2',
  );
}

const realRustc = process.env.HAUS_REAL_RUSTC || 'rustc';
const res = spawnSync(realRustc, forwardedArgs, { stdio: 'inherit', env: process.env });
if (res.error) {
  console.error(`win2k-rustc failed to invoke ${realRustc}:`, res.error.message);
  process.exit(1);
}
process.exit(res.status ?? 1);
