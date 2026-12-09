#!/usr/bin/env node
/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

/**
 * Linker wrapper for legacy Windows MSVC / lld-link targets.
 *
 * Ensures MIT-licensed `YY_Thunks_for_*.obj` appears BEFORE all Rust `.rlib`
 * archives (which contain `raw-dylib` synthetic import objects for post-XP
 * APIs such as `ProcessPrng` and `WaitOnAddress`) and Windows SDK `.lib`
 * archives, so the linker resolves every post-XP symbol directly to the
 * YY-Thunks COMDAT thunk without extracting forbidden import descriptors.
 */

import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

function decodeRsp(buf) {
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    return buf.subarray(2).toString('utf16le');
  }
  return buf.toString('utf8');
}

function splitRspArgs(text) {
  const args = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
    } else if (!inQuotes && /\s/.test(ch)) {
      if (cur.length > 0) {
        args.push(cur);
        cur = '';
      }
    } else {
      cur += ch;
    }
  }
  if (cur.length > 0) args.push(cur);
  return args;
}

function flattenArgs(rawArgs) {
  const flat = [];
  for (const arg of rawArgs) {
    if (arg.startsWith('@') && arg.length > 1) {
      const content = decodeRsp(readFileSync(arg.slice(1)));
      flat.push(...splitRspArgs(content));
    } else {
      flat.push(arg);
    }
  }
  return flat;
}

const rawArgs = process.argv.slice(2);
const realLinker =
  process.env.HAUS_REAL_LINKER || (process.platform === 'win32' ? 'link.exe' : 'lld-link');

const prefixArgs = [];
let idx = 0;
if (rawArgs[0] === '-flavor' && rawArgs[1]) {
  prefixArgs.push(rawArgs[0], rawArgs[1]);
  idx = 2;
} else if (/(?:^|[/\\])rust-lld(?:\.exe)?$/i.test(realLinker)) {
  prefixArgs.push('-flavor', 'link');
}

const flat = flattenArgs(rawArgs.slice(idx));
const hasVersionedSubsystem = flat.some((a) => /^\/subsystem:[^,]+,\d+\.\d+/i.test(a));
const isWin95Exe = flat.some((a) => /haus_win95_crt\.obj$/i.test(a));
const isWin2kMsvcrt = flat.some((a) => /msvcrt_win2k\.lib$/i.test(a));
const WIN95_DROP_LIB_RE =
  /^(?:.*[/\\])?(?:libcmt|msvcrt|vcruntime|libvcruntime|ucrt|libucrt|oldnames|legacy_stdio_definitions|ws2_32|bcrypt|bcryptprimitives|ntdll|ole32|oleaut32|userenv|crypt32|imm32|msimg32|uxtheme|d3d9|shlwapi|iphlpapi|psapi|ktmw32|dbghelp|windows\.0\.\d+\.\d+|api-ms-win-[^/\\]*)\.lib$/i;
const WIN2K_DROP_CRT_RE =
  /^(?:.*[/\\])?(?:libcmt|msvcrt|vcruntime|libvcruntime|ucrt|libucrt|oldnames|legacy_stdio_definitions)\.lib$/i;
const WIN2K_DROP_DEFAULTLIB_RE =
  /^\/defaultlib:(?:libcmt|msvcrt|vcruntime|libvcruntime|ucrt|libucrt|oldnames|legacy_stdio_definitions)(?:\.lib)?$/i;

const thunksFirst = [];
const win95PriorityLibs = [];
const remaining = [];

for (const arg of flat) {
  if (/(?:YY_Thunks_for_|haus_win(?:2k|95)_thunks|haus_win(?:2k|95)_sync|haus_win(?:2k|95)_wide|haus_win(?:2k|95)_crt)[^/\\]*\.obj$/i.test(arg)) {
    thunksFirst.push(arg);
  } else if (hasVersionedSubsystem && /^\/subsystem:[^,]+$/i.test(arg)) {
    // Drop rustc's unversioned `/SUBSYSTEM:windows` when a versioned subsystem is set.
    continue;
  } else if (isWin95Exe && (WIN95_DROP_LIB_RE.test(arg) || /^\/defaultlib:/i.test(arg))) {
    // Under Win95 /NODEFAULTLIB, drop rustc-injected MSVC CRT and post-Win95 import libraries.
    continue;
  } else if (isWin2kMsvcrt && (WIN2K_DROP_CRT_RE.test(arg) || WIN2K_DROP_DEFAULTLIB_RE.test(arg))) {
    // Under Win2K + stock msvcrt.dll, drop host SDK libcmt/libucrt (which ship SSE2)
    // while keeping SDK defaultlib directives (uuid.lib, etc.) needed by YY_Thunks_for_Win2K.obj.
    continue;
  } else if (isWin95Exe && /^(?:.*[/\\])?(?:wsock32|crtdll)\.lib$/i.test(arg)) {
    // Place wsock32.lib & crtdll.lib before .rlib archives so WSOCK32.dll wins over raw-dylib ws2_32.dll.
    win95PriorityLibs.push(arg);
  } else {
    remaining.push(arg);
  }
}

const reordered = [...thunksFirst, ...win95PriorityLibs, ...remaining];
const rspPath = join(tmpdir(), `haus-xp-link-${process.pid}-${Date.now()}.rsp`);
const rspBody = reordered
  .map((a) => (/\s|"/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a))
  .join('\n');
writeFileSync(rspPath, rspBody, 'utf8');

const childEnv = { ...process.env };
if (process.env.HAUS_LINKER_DYLD_PATH) {
  childEnv.DYLD_FALLBACK_LIBRARY_PATH = process.env.HAUS_LINKER_DYLD_PATH;
}

const res = spawnSync(realLinker, [...prefixArgs, `@${rspPath}`], {
  stdio: 'inherit',
  env: childEnv,
});
if (res.error) {
  console.error(`xp-link failed to execute ${realLinker}:`, res.error.message);
  process.exit(1);
}
process.exit(res.status ?? 1);
