/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

/**
 * Shared cross-compilation sysroot & LLVM/xwin environment helpers for
 * `win2k-build.ts` and `win95-build.ts`.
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
import { homedir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';

export interface SysrootPatch {
  relPath: string;
  apply: (orig: string, absSrc: string) => string;
}

export function findExecutable(candidates: readonly string[], searchPath?: string): string | null {
  const probeEnv = searchPath ? { ...process.env, PATH: searchPath } : process.env;
  for (const candidate of candidates) {
    if (candidate.includes('/') || candidate.includes('\\')) {
      if (existsSync(candidate)) return candidate;
      continue;
    }
    const probe = spawnSync(process.platform === 'win32' ? 'where.exe' : 'which', [candidate], {
      encoding: 'utf8',
      env: probeEnv,
    });
    if (probe.status === 0) {
      const first = probe.stdout.trim().split(/\r?\n/)[0];
      if (first) return first;
    }
  }
  return null;
}

export function prependPath(dir: string | null | undefined, current: string | undefined): string {
  if (!dir) return current ?? '';
  return current ? `${dir}${delimiter}${current}` : dir;
}

function linkEntry(target: string, linkPath: string): void {
  const isDir = lstatSync(target).isDirectory();
  if (process.platform === 'win32' && !isDir) {
    copyFileSync(target, linkPath);
    return;
  }
  const linkType = isDir ? (process.platform === 'win32' ? 'junction' : 'dir') : 'file';
  symlinkSync(target, linkPath, linkType);
}

function mirrorPathTree(
  srcRoot: string,
  dstRoot: string,
  relSegments: readonly string[],
  leafContent: string,
): void {
  let curSrc = srcRoot;
  let curDst = dstRoot;
  mkdirSync(curDst, { recursive: true });
  for (let i = 0; i < relSegments.length; i++) {
    const seg = relSegments[i]!;
    for (const entry of readdirSync(curSrc)) {
      if (entry === seg) continue;
      linkEntry(join(curSrc, entry), join(curDst, entry));
    }
    curSrc = join(curSrc, seg);
    curDst = join(curDst, seg);
    if (i < relSegments.length - 1) {
      mkdirSync(curDst, { recursive: true });
    }
  }
  writeFileSync(curDst, leafContent, 'utf8');
}

export function patchStdDetectCheckFor(orig: string, srcPath: string): string {
  const needle = 'fn check_for(x: Feature) -> bool {\n    cache::test(x as u32)\n}';
  const needleCrlf = needle.replace(/\n/g, '\r\n');
  const replacement = [
    'fn check_for(x: Feature) -> bool {',
    '    if cfg!(all(target_os = "windows", target_arch = "x86", not(target_feature = "sse"))) {',
    '        return false;',
    '    }',
    '    cache::test(x as u32)',
    '}',
  ].join('\n');
  if (orig.includes(needle)) return orig.replace(needle, replacement);
  if (orig.includes(needleCrlf)) return orig.replace(needleCrlf, replacement);
  throw new Error(`Unexpected std_detect mod.rs format at ${srcPath}`);
}

export function stagePatchedSysroot(
  sysrootCacheDir: string,
  realSysroot: string,
  patches: readonly SysrootPatch[],
): string {
  const computed = patches.map((patch) => {
    const absSrc = join(realSysroot, patch.relPath);
    if (!existsSync(absSrc)) {
      throw new Error(
        `Missing rust-src component at ${absSrc}. Install via: rustup component add rust-src`,
      );
    }
    const orig = readFileSync(absSrc, 'utf8');
    return {
      relPath: patch.relPath,
      absDst: join(sysrootCacheDir, patch.relPath),
      content: patch.apply(orig, absSrc),
    };
  });

  const upToDate = computed.every(
    (p) => existsSync(p.absDst) && readFileSync(p.absDst, 'utf8') === p.content,
  );
  if (upToDate) return sysrootCacheDir;

  rmSync(sysrootCacheDir, { recursive: true, force: true });
  // Stage first patch cleanly mirroring directory tree, then overlay additional patches.
  const first = computed[0]!;
  mirrorPathTree(realSysroot, sysrootCacheDir, first.relPath.split('/'), first.content);

  for (let i = 1; i < computed.length; i++) {
    const p = computed[i]!;
    const segs = p.relPath.split('/');
    let curSrc = realSysroot;
    let curDst = sysrootCacheDir;
    for (let s = 0; s < segs.length - 1; s++) {
      const seg = segs[s]!;
      const nextSrc = join(curSrc, seg);
      const nextDst = join(curDst, seg);
      if (!existsSync(nextDst) || lstatSync(nextDst).isSymbolicLink()) {
        if (existsSync(nextDst)) rmSync(nextDst, { recursive: true, force: true });
        mkdirSync(nextDst, { recursive: true });
        for (const entry of readdirSync(nextSrc)) {
          if (entry === segs[s + 1]) continue;
          linkEntry(join(nextSrc, entry), join(nextDst, entry));
        }
      }
      curSrc = nextSrc;
      curDst = nextDst;
    }
    if (existsSync(p.absDst) && lstatSync(p.absDst).isSymbolicLink()) {
      rmSync(p.absDst, { force: true });
    }
    writeFileSync(p.absDst, p.content, 'utf8');
  }

  return sysrootCacheDir;
}

export function resolveRustToolchainEnv(repoRoot: string): {
  envPath: string;
  realCargo: string;
  realRustc: string;
  rustSysroot: string;
} {
  const manifestJson = JSON.parse(
    readFileSync(resolve(repoRoot, 'packages/gpui/manifest.json'), 'utf8'),
  ) as { rustToolchain: string };

  let envPath = process.env.PATH ?? '';
  if (process.platform === 'darwin') {
    const rustupBin = join(
      homedir(),
      '.rustup',
      'toolchains',
      `${manifestJson.rustToolchain}-aarch64-apple-darwin`,
      'bin',
    );
    if (existsSync(rustupBin)) envPath = prependPath(rustupBin, envPath);
  }

  const realCargo = findExecutable(['cargo'], envPath) ?? 'cargo';
  const realRustc = findExecutable(['rustc'], envPath) ?? 'rustc';
  const probe = spawnSync(realRustc, ['--print', 'sysroot'], {
    encoding: 'utf8',
    env: { ...process.env, PATH: envPath },
  });
  if (probe.status !== 0) {
    throw new Error(`Failed to resolve Rust sysroot via ${realRustc}.`);
  }
  return { envPath, realCargo, realRustc, rustSysroot: probe.stdout.trim() };
}

export function resolveRustcWrapper(
  repoRoot: string,
  scriptDir: string,
  realRustc: string,
  envPath: string,
): string {
  if (process.platform !== 'win32') {
    return resolve(scriptDir, 'win2k-rustc.mjs');
  }
  const src = resolve(scriptDir, 'win2k-rustc-wrapper.rs');
  const outExe = resolve(repoRoot, '.cache/win2k-rustc-wrapper.exe');
  const stamp = resolve(repoRoot, '.cache/win2k-rustc-wrapper.stamp');
  const srcText = readFileSync(src, 'utf8');
  if (!existsSync(outExe) || !existsSync(stamp) || readFileSync(stamp, 'utf8') !== srcText) {
    mkdirSync(dirname(outExe), { recursive: true });
    const res = spawnSync(realRustc, ['-O', src, '-o', outExe], {
      cwd: repoRoot,
      stdio: 'inherit',
      env: { ...process.env, PATH: envPath },
    });
    if (res.status !== 0 || !existsSync(outExe)) {
      throw new Error(`Failed to compile Windows rustc wrapper ${src} (exit ${res.status}).`);
    }
    writeFileSync(stamp, srcText, 'utf8');
  }
  return outExe;
}

export function configureXwinClangEnv(
  cargoEnv: NodeJS.ProcessEnv,
  repoRoot: string,
  rustSysroot: string,
  targetIdent: string,
  baseRustflags: string,
  toolchainLabel: string,
): void {
  const xwinDir = resolve(repoRoot, '.cache/xwin-x86');
  const crtInc = join(xwinDir, 'crt/include');
  const ucrtInc = join(xwinDir, 'sdk/include/ucrt');
  const sharedInc = join(xwinDir, 'sdk/include/shared');
  const umInc = join(xwinDir, 'sdk/include/um');
  const crtLib = join(xwinDir, 'crt/lib/x86');
  const ucrtLib = join(xwinDir, 'sdk/lib/ucrt/x86');
  const umLib = join(xwinDir, 'sdk/lib/um/x86');
  if (!existsSync(crtInc) || !existsSync(umLib)) {
    throw new Error(
      `Missing Windows x86 cross sysroot at ${xwinDir}; run on Windows or populate .cache/xwin-x86.`,
    );
  }

  const clangCl = findExecutable([
    '/opt/homebrew/opt/llvm/bin/clang-cl',
    'clang-cl',
    '/usr/bin/clang-cl',
  ]);
  const llvmLib = findExecutable([
    '/opt/homebrew/opt/llvm/bin/llvm-lib',
    'llvm-lib',
    '/opt/homebrew/opt/llvm/bin/llvm-ar',
    'llvm-ar',
  ]);
  const llvmDlltool = findExecutable(['/opt/homebrew/opt/llvm/bin/llvm-dlltool', 'llvm-dlltool']);
  const cmakeBin = findExecutable(['/opt/homebrew/bin/cmake', 'cmake']);
  const ninjaBin = findExecutable(['/opt/homebrew/bin/ninja', 'ninja']);
  const rustHostArch =
    process.arch === 'arm64' ? 'aarch64-apple-darwin' : 'x86_64-unknown-linux-gnu';
  const realLinker = findExecutable([
    resolve(repoRoot, '.cache/cross-bin/lld-link'),
    '/opt/homebrew/opt/llvm/bin/lld-link',
    'lld-link',
    join(rustSysroot, 'lib/rustlib', rustHostArch, 'bin/rust-lld'),
  ]);

  if (!clangCl || !realLinker || !cmakeBin || !ninjaBin) {
    throw new Error(
      `Cross-compiling requires clang-cl, lld-link, cmake, and ninja (clang-cl=${clangCl}, linker=${realLinker}, cmake=${cmakeBin}, ninja=${ninjaBin}).`,
    );
  }

  const llvmBinDir = dirname(clangCl);
  delete cargoEnv.SDKROOT;
  delete cargoEnv.MACOSX_DEPLOYMENT_TARGET;
  delete cargoEnv.CPATH;
  delete cargoEnv.C_INCLUDE_PATH;
  delete cargoEnv.CPLUS_INCLUDE_PATH;
  cargoEnv.PATH = prependPath(dirname(ninjaBin), cargoEnv.PATH);
  cargoEnv.PATH = prependPath(dirname(cmakeBin), cargoEnv.PATH);
  cargoEnv.PATH = prependPath(llvmBinDir, cargoEnv.PATH);
  cargoEnv.CMAKE = cmakeBin;
  cargoEnv.CMAKE_GENERATOR = 'Ninja';
  cargoEnv.HAUS_REAL_LINKER = realLinker;
  if (llvmDlltool) cargoEnv.HAUS_DLLTOOL = llvmDlltool;
  if (process.platform === 'darwin') {
    const rustLib = join(rustSysroot, 'lib');
    cargoEnv.DYLD_FALLBACK_LIBRARY_PATH ??= rustLib;
    cargoEnv.HAUS_LINKER_DYLD_PATH ??= rustLib;
  }

  const includeDirs = [crtInc, ucrtInc, sharedInc, umInc];
  cargoEnv.INCLUDE = includeDirs.join(';');
  const sysIncludes = includeDirs.map((p) => `-imsvc${p}`).join(' ');
  const ia32ClangFlags = `--target=i586-pc-windows-msvc /clang:-march=pentium /clang:-mno-sse /clang:-mno-sse2 ${sysIncludes}`;
  const cmakeToolchainPath = resolve(repoRoot, `.cache/${toolchainLabel}-cmake-toolchain.cmake`);
  const cmakeEsc = (p: string) => p.replace(/\\/g, '/');
  writeFileSync(
    cmakeToolchainPath,
    [
      'set(CMAKE_SYSTEM_NAME Windows)',
      'set(CMAKE_SYSTEM_PROCESSOR x86)',
      'set(CMAKE_TRY_COMPILE_TARGET_TYPE STATIC_LIBRARY)',
      `set(CMAKE_C_COMPILER "${cmakeEsc(clangCl)}")`,
      `set(CMAKE_CXX_COMPILER "${cmakeEsc(clangCl)}")`,
      ...(llvmLib ? [`set(CMAKE_AR "${cmakeEsc(llvmLib)}")`] : []),
      '',
    ].join('\n'),
    'utf8',
  );

  const upper = targetIdent.toUpperCase();
  cargoEnv[`CMAKE_TOOLCHAIN_FILE_${targetIdent}`] = cmakeToolchainPath;
  cargoEnv[`CC_${targetIdent}`] = clangCl;
  cargoEnv[`CXX_${targetIdent}`] = clangCl;
  if (llvmLib) cargoEnv[`AR_${targetIdent}`] = llvmLib;
  cargoEnv[`CFLAGS_${targetIdent}`] = ia32ClangFlags;
  cargoEnv[`CXXFLAGS_${targetIdent}`] = ia32ClangFlags;
  cargoEnv[`BINDGEN_EXTRA_CLANG_ARGS_${targetIdent}`] =
    `--target=i586-pc-windows-msvc -mno-sse -mno-sse2 -march=pentium ${includeDirs.map((p) => `-isystem${p}`).join(' ')}`;

  const libPaths = [crtLib, ucrtLib, umLib].map((p) => `-L native=${p}`).join(' ');
  cargoEnv[`CARGO_TARGET_${upper}_RUSTFLAGS`] = `${baseRustflags} ${libPaths}`;
}

export function configureWindowsHostLlvmEnv(
  cargoEnv: NodeJS.ProcessEnv,
  repoRoot: string,
  rustSysroot: string,
  targetIdent: string,
  toolchainLabel: string,
  useGnu = false,
): void {
  const llvmProgramFiles = 'C:\\Program Files\\LLVM\\bin';
  const searchPath = existsSync(llvmProgramFiles)
    ? prependPath(llvmProgramFiles, cargoEnv.PATH)
    : cargoEnv.PATH;
  const rustHostBin = join(rustSysroot, 'lib/rustlib/x86_64-pc-windows-msvc/bin');
  const lldLink = findExecutable(
    [
      join(llvmProgramFiles, 'lld-link.exe'),
      'lld-link.exe',
      'lld-link',
      join(rustHostBin, 'rust-lld.exe'),
      'rust-lld.exe',
    ],
    searchPath,
  );
  // VS2022 link.exe rejects /SUBSYSTEM:WINDOWS,5.00 and 4.00; prefer lld-link / rust-lld.
  cargoEnv.HAUS_REAL_LINKER = process.env.HAUS_REAL_LINKER || lldLink || 'link.exe';

  const dlltool = findExecutable(
    [
      join(llvmProgramFiles, 'llvm-dlltool.exe'),
      'llvm-dlltool.exe',
      'llvm-dlltool',
      'lib.exe',
      join(llvmProgramFiles, 'llvm-lib.exe'),
    ],
    searchPath,
  );
  if (dlltool) cargoEnv.HAUS_DLLTOOL = dlltool;

  if (useGnu) {
    const cflags = '-march=pentium -mno-sse -mno-sse2';
    cargoEnv.CFLAGS = [process.env.CFLAGS, cflags].filter(Boolean).join(' ');
    cargoEnv.CXXFLAGS = [process.env.CXXFLAGS, cflags].filter(Boolean).join(' ');
    cargoEnv[`CFLAGS_${targetIdent}`] = cflags;
    cargoEnv[`CXXFLAGS_${targetIdent}`] = cflags;
    return;
  }

  const clangCl = findExecutable(
    [join(llvmProgramFiles, 'clang-cl.exe'), 'clang-cl.exe', 'clang-cl'],
    searchPath,
  );
  const llvmLib = findExecutable(
    [join(llvmProgramFiles, 'llvm-lib.exe'), 'llvm-lib.exe', 'lib.exe'],
    searchPath,
  );
  const ninjaBin = findExecutable(['ninja.exe', 'ninja'], searchPath);
  if (clangCl && ninjaBin) {
    cargoEnv.PATH = prependPath(dirname(clangCl), cargoEnv.PATH);
    cargoEnv.CMAKE_GENERATOR = 'Ninja';
    const ia32ClangFlags =
      '--target=i586-pc-windows-msvc /clang:-march=pentium /clang:-mno-sse /clang:-mno-sse2';
    const cmakeToolchainPath = resolve(repoRoot, `.cache/${toolchainLabel}-win-toolchain.cmake`);
    const cmakeEsc = (p: string) => p.replace(/\\/g, '/');
    mkdirSync(dirname(cmakeToolchainPath), { recursive: true });
    writeFileSync(
      cmakeToolchainPath,
      [
        'set(CMAKE_SYSTEM_NAME Windows)',
        'set(CMAKE_SYSTEM_PROCESSOR x86)',
        'set(CMAKE_TRY_COMPILE_TARGET_TYPE STATIC_LIBRARY)',
        `set(CMAKE_C_COMPILER "${cmakeEsc(clangCl)}")`,
        `set(CMAKE_CXX_COMPILER "${cmakeEsc(clangCl)}")`,
        ...(llvmLib ? [`set(CMAKE_AR "${cmakeEsc(llvmLib)}")`] : []),
        '',
      ].join('\n'),
      'utf8',
    );
    cargoEnv[`CMAKE_TOOLCHAIN_FILE_${targetIdent}`] = cmakeToolchainPath;
    cargoEnv[`CC_${targetIdent}`] = clangCl;
    cargoEnv[`CXX_${targetIdent}`] = clangCl;
    if (llvmLib) cargoEnv[`AR_${targetIdent}`] = llvmLib;
    cargoEnv[`CFLAGS_${targetIdent}`] = ia32ClangFlags;
    cargoEnv[`CXXFLAGS_${targetIdent}`] = ia32ClangFlags;
    cargoEnv[`BINDGEN_EXTRA_CLANG_ARGS_${targetIdent}`] =
      '--target=i586-pc-windows-msvc -mno-sse -mno-sse2 -march=pentium';
    return;
  }

  cargoEnv.CFLAGS = [process.env.CFLAGS, '/arch:IA32'].filter(Boolean).join(' ');
  cargoEnv.CXXFLAGS = [process.env.CXXFLAGS, '/arch:IA32'].filter(Boolean).join(' ');
  cargoEnv[`CFLAGS_${targetIdent}`] = '/arch:IA32';
  cargoEnv[`CXXFLAGS_${targetIdent}`] = '/arch:IA32';
}
