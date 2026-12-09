/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

/**
 * Automated PE & Pentium (i586) ISA audit gate for stock Windows 95 RTM (4.00.950).
 *
 * Verifies:
 *  1. 32-bit x86 PE32 with MajorSubsystemVersion == 4, MinorSubsystemVersion == 0.
 *  2. Static IAT strictly limited to the 9 stock Win95 RTM system DLLs:
 *     kernel32, user32, gdi32, advapi32, shell32, comdlg32, wsock32, winmm, crtdll.
 *  3. Zero `*W` Unicode Win32 imports (except WideCharToMultiByte / MultiByteToWideChar).
 *  4. Zero post-Win95-RTM (OSR2 / Win98 / NT4 / Win2000 / XP+) symbols.
 *  5. Zero SSE / SSE2 / AVX instructions AND zero i686 (cmov* / fcomi* / fucomi* / fcmov*)
 *     instructions anywhere in `.text`.
 */

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';

import { auditZeroedRdataRelocs } from './pe/reloc-audit.mjs';
import {
  CRTDLL_WIN95_RTM_EXPORTS,
  FORBIDDEN_DLL_PREFIXES,
  WIN95_FORBIDDEN_DLLS,
  WIN95_POST_RTM_FORBIDDEN_EXPORTS,
  WIN95_RTM_ALLOWED_DLLS,
  WSOCK32_WIN95_RTM_EXPORTS,
  WSOCK32_WIN95_RTM_ORDINALS,
} from './pe/win95-tables.mjs';

const DEFAULT_WIN95_BINARY = resolve(
  import.meta.dirname,
  '..',
  'apps/desktop/out/gpui-legacy/haus-desktop-win95.exe',
);
const DEFAULT_EXPORTS_PATH = resolve(
  import.meta.dirname,
  '..',
  'packages/gpui/vendor/gpuix/packages/host-legacy/resources/xp-pe-exports.json.gz',
);

const IMAGE_FILE_MACHINE_I386 = 0x014c;
const IMAGE_FILE_DLL = 0x2000;
const PE32_MAGIC = 0x010b;

// Forbidden SSE / SSE2 / AVX instructions (matches verify-pe-xp.mjs IA32 profile)
const SSE_FORBIDDEN_RE =
  /\b(?:xmm\d+|ymm\d+|zmm\d+|movss|movsd|movaps|movups|movdqa|movdqu|movlpd|movhpd|movlps|movhps|addss|subss|mulss|divss|addsd|subsd|mulsd|divsd|addps|addpd|subps|subpd|mulps|mulpd|divps|divpd|sqrtss|sqrtsd|sqrtps|sqrtpd|xorps|xorpd|andps|andpd|orps|orpd|pxor|pand|por|padd|psub|pmul|pshuf|pcmpeq|pcmpgt|pmovmskb|cvtsi2sd|cvtsi2ss|cvtsd2si|cvtss2si|cvttsd2si|cvttss2si|cvtsd2ss|cvtss2sd|ucomisd|ucomiss|comisd|comiss|ldmxcsr|stmxcsr|sfence|lfence|mfence)\b/i;

const STRING_MOVSD_RE = /^(?:rep[nez]*\s+)?movsd(?:\s+dword\b|\s*$)/i;

// Forbidden i686 (Pentium Pro / Pentium II+) instructions on true i586 Pentium hardware
const I686_FORBIDDEN_RE =
  /\b(?:cmov[a-z]+|fcomi|fcomip|fucomi|fucomip|fcmov[a-z]+|sysenter|sysexit|fxsave|fxrstor|rdpmc|nopl)\b/i;

function parseArgs(argv) {
  const opts = {
    binary: DEFAULT_WIN95_BINARY,
    allowConsole: false,
    exportsPath: DEFAULT_EXPORTS_PATH,
    skipIsa: false,
    json: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--allow-console') opts.allowConsole = true;
    else if (arg === '--exports') opts.exportsPath = resolve(argv[++i] ?? '');
    else if (arg === '--skip-isa') opts.skipIsa = true;
    else if (arg === '--json') opts.json = true;
    else if (!arg.startsWith('-')) opts.binary = resolve(arg);
    else throw new Error(`Unknown flag: ${arg}`);
  }
  return opts;
}

function readCString(buf, offset) {
  if (offset < 0 || offset >= buf.length) return '';
  let end = offset;
  while (end < buf.length && buf[end] !== 0) end++;
  return buf.subarray(offset, end).toString('ascii');
}

function rvaToOffset(rva, sections) {
  for (const sec of sections) {
    const span = Math.max(sec.virtualSize, sec.rawSize);
    if (rva >= sec.virtualAddress && rva < sec.virtualAddress + span) {
      const off = sec.rawPointer + (rva - sec.virtualAddress);
      return off < sec.rawPointer + sec.rawSize ? off : -1;
    }
  }
  return -1;
}

function parsePe32(buf) {
  if (buf.length < 0x40 || buf.readUInt16LE(0) !== 0x5a4d) {
    throw new Error('Not a valid MZ/PE executable.');
  }
  const peOffset = buf.readUInt32LE(0x3c);
  if (peOffset + 24 > buf.length || buf.readUInt32LE(peOffset) !== 0x00004550) {
    throw new Error('Invalid PE signature.');
  }
  const coffOff = peOffset + 4;
  const machine = buf.readUInt16LE(coffOff);
  const sectionCount = buf.readUInt16LE(coffOff + 2);
  const optHeaderSize = buf.readUInt16LE(coffOff + 16);
  const characteristics = buf.readUInt16LE(coffOff + 18);

  const optOff = coffOff + 20;
  const magic = buf.readUInt16LE(optOff);
  if (magic !== PE32_MAGIC) {
    throw new Error(`Expected PE32 (0x010b) for Win95 i586, got 0x${magic.toString(16)}.`);
  }
  const majorOsVersion = buf.readUInt16LE(optOff + 40);
  const minorOsVersion = buf.readUInt16LE(optOff + 42);
  const majorSubsystemVersion = buf.readUInt16LE(optOff + 48);
  const minorSubsystemVersion = buf.readUInt16LE(optOff + 50);
  const subsystem = buf.readUInt16LE(optOff + 68);
  const numRvaAndSizes = buf.readUInt32LE(optOff + 92);
  const dataDirOff = optOff + 96;

  const dataDirs = [];
  for (let i = 0; i < Math.min(numRvaAndSizes, 16); i++) {
    dataDirs.push({
      rva: buf.readUInt32LE(dataDirOff + i * 8),
      size: buf.readUInt32LE(dataDirOff + i * 8 + 4),
    });
  }

  const sections = [];
  const secTableOff = optOff + optHeaderSize;
  for (let i = 0; i < sectionCount; i++) {
    const o = secTableOff + i * 40;
    sections.push({
      name: buf
        .subarray(o, o + 8)
        .toString('ascii')
        .replace(/\0+$/, ''),
      virtualSize: buf.readUInt32LE(o + 8),
      virtualAddress: buf.readUInt32LE(o + 12),
      rawSize: buf.readUInt32LE(o + 16),
      rawPointer: buf.readUInt32LE(o + 20),
    });
  }

  const imports = [];
  const impDir = dataDirs[1];
  if (impDir && impDir.rva !== 0) {
    let off = rvaToOffset(impDir.rva, sections);
    while (off >= 0 && off + 20 <= buf.length) {
      const origFirstThunk = buf.readUInt32LE(off);
      const nameRva = buf.readUInt32LE(off + 12);
      const firstThunk = buf.readUInt32LE(off + 16);
      if (origFirstThunk === 0 && nameRva === 0 && firstThunk === 0) break;

      const dllName = readCString(buf, rvaToOffset(nameRva, sections)).toLowerCase();
      const thunkRva = origFirstThunk !== 0 ? origFirstThunk : firstThunk;
      const symbols = [];
      let thunkOff = rvaToOffset(thunkRva, sections);
      while (thunkOff >= 0 && thunkOff + 4 <= buf.length) {
        const val = buf.readUInt32LE(thunkOff);
        if (val === 0) break;
        if ((val & 0x80000000) !== 0) {
          symbols.push({ kind: 'ordinal', ordinal: val & 0xffff });
        } else {
          const hintOff = rvaToOffset(val, sections);
          symbols.push({ kind: 'name', name: readCString(buf, hintOff + 2) });
        }
        thunkOff += 4;
      }
      imports.push({ dll: dllName, symbols });
      off += 20;
    }
  }

  const delayImports = [];
  const delayDir = dataDirs[13];
  if (delayDir && delayDir.rva !== 0) {
    let off = rvaToOffset(delayDir.rva, sections);
    while (off >= 0 && off + 32 <= buf.length) {
      const attrs = buf.readUInt32LE(off);
      const nameRva = buf.readUInt32LE(off + 4);
      if (attrs === 0 && nameRva === 0) break;
      if ((attrs & 1) !== 0) {
        const nameOff = rvaToOffset(nameRva, sections);
        if (nameOff >= 0) delayImports.push(readCString(buf, nameOff).toLowerCase());
      }
      off += 32;
    }
  }

  return {
    machine,
    isDll: (characteristics & IMAGE_FILE_DLL) !== 0,
    majorOsVersion,
    minorOsVersion,
    majorSubsystemVersion,
    minorSubsystemVersion,
    subsystem,
    imports,
    delayImports,
  };
}

function findObjdump() {
  const candidates = [
    '/opt/homebrew/opt/llvm/bin/llvm-objdump',
    'C:\\Program Files\\LLVM\\bin\\llvm-objdump.exe',
    'llvm-objdump',
    'objdump',
  ];
  for (const bin of candidates) {
    if ((bin.startsWith('/') || /^[A-Za-z]:\\/.test(bin)) && !existsSync(bin)) continue;
    const probe = spawnSync(bin, ['--version'], { encoding: 'utf8' });
    if (probe.status === 0) return bin;
  }
  return null;
}

function auditPentiumIsa(binaryPath, skipIsa, errors) {
  if (skipIsa) return { status: 'skipped' };
  const objdump = findObjdump();
  if (!objdump) {
    errors.push('[ISA TOOL MISSING] Neither llvm-objdump nor objdump found on PATH.');
    return { status: 'missing-tool' };
  }
  const proc = spawnSync(objdump, ['-d', '--no-show-raw-insn', binaryPath], {
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
  });
  if (proc.status !== 0) {
    errors.push(`[ISA SCAN ERROR] ${objdump} exited ${proc.status}: ${proc.stderr.trim()}`);
    return { status: 'error' };
  }

  let currentFn = '<unknown>';
  let instructionCount = 0;
  let sseHits = 0;
  let i686Hits = 0;
  const sseSamples = [];
  const i686Samples = [];

  for (const line of proc.stdout.split('\n')) {
    const fnMatch = /^[0-9a-fA-F]+\s+<([^>]+)>:/.exec(line);
    if (fnMatch) {
      currentFn = fnMatch[1];
      continue;
    }
    const tab = line.indexOf('\t');
    if (tab < 0) continue;
    const insn = line.slice(tab + 1).trim();
    if (!insn) continue;
    instructionCount++;

    if (SSE_FORBIDDEN_RE.test(insn) && !STRING_MOVSD_RE.test(insn)) {
      sseHits++;
      if (sseSamples.length < 25) sseSamples.push(`${currentFn}: ${insn}`);
    }
    if (I686_FORBIDDEN_RE.test(insn)) {
      i686Hits++;
      if (i686Samples.length < 25) i686Samples.push(`${currentFn}: ${insn}`);
    }
  }

  if (sseHits > 0) {
    errors.push(
      `[ISA VIOLATION: SSE/SSE2/AVX] Found ${sseHits} forbidden vector instruction(s) (first ${sseSamples.length}):\n  - ${sseSamples.join('\n  - ')}`,
    );
  }
  if (i686Hits > 0) {
    errors.push(
      `[ISA VIOLATION: i686] Found ${i686Hits} Pentium Pro+ (cmov/fcomi/nopl) instruction(s) (first ${i686Samples.length}):\n  - ${i686Samples.join('\n  - ')}`,
    );
  }
  return { status: 'scanned', tool: objdump, instructionCount, sseHits, i686Hits };
}

function isWideWin32Symbol(dll, name) {
  if (dll === 'crtdll.dll' || dll === 'wsock32.dll') return false;
  if (name === 'WideCharToMultiByte' || name === 'MultiByteToWideChar') return false;
  return /[a-z0-9]W$/.test(name);
}

function verifyWin95Pe(opts) {
  const buf = readFileSync(opts.binary);
  const pe = parsePe32(buf);
  const win2kBaseline = existsSync(opts.exportsPath)
    ? JSON.parse(gunzipSync(readFileSync(opts.exportsPath)).toString('utf8')).x86_5_0_2195
    : null;

  const errors = [];

  if (pe.machine !== IMAGE_FILE_MACHINE_I386) {
    errors.push(`[PE MACHINE] Expected i386 (0x014c), got 0x${pe.machine.toString(16)}.`);
  }
  if (pe.majorSubsystemVersion !== 4 || pe.minorSubsystemVersion !== 0) {
    errors.push(
      `[PE SUBSYSTEM] Expected 4.00 for Windows 95 RTM, got ${pe.majorSubsystemVersion}.${String(pe.minorSubsystemVersion).padStart(2, '0')}.`,
    );
  }
  if (pe.majorOsVersion > 4 || (pe.majorOsVersion === 4 && pe.minorOsVersion > 0)) {
    errors.push(
      `[PE OS VERSION] Expected <= 4.00, got ${pe.majorOsVersion}.${String(pe.minorOsVersion).padStart(2, '0')}.`,
    );
  }
  if (!pe.isDll && pe.subsystem !== 2 && !(opts.allowConsole && pe.subsystem === 3)) {
    errors.push(`[PE SUBSYSTEM TYPE] Expected WINDOWS_GUI (2), got ${pe.subsystem}.`);
  }
  for (const dll of pe.delayImports) {
    errors.push(
      `[FORBIDDEN DELAY IMPORT] ${dll} (stock Win95 RTM build must have zero delay-load imports).`,
    );
  }

  let totalImportedSymbols = 0;
  let wideStubHits = 0;

  for (const imp of pe.imports) {
    totalImportedSymbols += imp.symbols.length;
    const isForbiddenPrefix = FORBIDDEN_DLL_PREFIXES.some((p) => imp.dll.startsWith(p));
    if (WIN95_FORBIDDEN_DLLS.has(imp.dll) || isForbiddenPrefix) {
      errors.push(`[FORBIDDEN WIN95 STATIC DLL] ${imp.dll} (${imp.symbols.length} symbol(s))`);
      continue;
    }
    if (!WIN95_RTM_ALLOWED_DLLS.has(imp.dll)) {
      errors.push(
        `[UNALLOWLISTED STATIC DLL] ${imp.dll} is not in stock Win95 RTM 9-DLL allowlist.`,
      );
      continue;
    }

    const win2kNames = win2kBaseline?.[imp.dll]?.names
      ? new Set(win2kBaseline[imp.dll].names)
      : null;

    for (const sym of imp.symbols) {
      if (sym.kind !== 'name') {
        if (imp.dll === 'wsock32.dll' && WSOCK32_WIN95_RTM_ORDINALS.has(sym.ordinal)) {
          continue;
        }
        errors.push(`[ORDINAL IMPORT] ${imp.dll}!#${sym.ordinal} (not in Win95 RTM allowlist).`);
        continue;
      }
      const key = `${imp.dll}!${sym.name.toLowerCase()}`;
      if (isWideWin32Symbol(imp.dll, sym.name)) {
        wideStubHits++;
        errors.push(`[FORBIDDEN W-API STUB ON WIN95] ${imp.dll}!${sym.name}`);
      } else if (WIN95_POST_RTM_FORBIDDEN_EXPORTS.has(key)) {
        errors.push(`[FORBIDDEN POST-WIN95-RTM EXPORT] ${imp.dll}!${sym.name}`);
      } else if (imp.dll === 'crtdll.dll' && !CRTDLL_WIN95_RTM_EXPORTS.has(sym.name)) {
        errors.push(`[MISSING WIN95 CRTDLL EXPORT] crtdll.dll!${sym.name}`);
      } else if (imp.dll === 'wsock32.dll' && !WSOCK32_WIN95_RTM_EXPORTS.has(sym.name)) {
        errors.push(`[MISSING WIN95 WINSOCK 1.1 EXPORT] wsock32.dll!${sym.name}`);
      } else if (
        imp.dll !== 'crtdll.dll' &&
        imp.dll !== 'wsock32.dll' &&
        win2kNames &&
        !win2kNames.has(sym.name)
      ) {
        errors.push(`[POST-2000 EXPORT] ${imp.dll}!${sym.name}`);
      }
    }
  }

  auditZeroedRdataRelocs(buf, errors);
  const isa = auditPentiumIsa(opts.binary, opts.skipIsa, errors);

  return {
    ok: errors.length === 0,
    binary: opts.binary,
    subsystemVersion: `${pe.majorSubsystemVersion}.${String(pe.minorSubsystemVersion).padStart(2, '0')}`,
    osVersion: `${pe.majorOsVersion}.${String(pe.minorOsVersion).padStart(2, '0')}`,
    subsystem: pe.subsystem,
    staticDlls: pe.imports.map((i) => ({ dll: i.dll, count: i.symbols.length })),
    totalImportedSymbols,
    wideStubHits,
    isa,
    errors,
  };
}

try {
  const opts = parseArgs(process.argv.slice(2));
  const report = verifyWin95Pe(opts);
  if (opts.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    const tag = report.ok ? 'PASS' : 'FAIL';
    console.log(
      `[${tag}] PE Win95 RTM (4.00.950 / i586) Audit: ${report.binary} (subsystem ${report.subsystemVersion}, os ${report.osVersion})`,
    );
    console.log(
      `  Static IAT: ${report.staticDlls.length} DLL(s), ${report.totalImportedSymbols} symbol(s): ${report.staticDlls.map((d) => `${d.dll}(${d.count})`).join(', ')}`,
    );
    console.log(
      `  ISA Audit (pentium i586): ${report.isa.status} (instructions=${report.isa.instructionCount ?? 0}, sse=${report.isa.sseHits ?? 0}, i686=${report.isa.i686Hits ?? 0})`,
    );
    for (const e of report.errors) console.error(`  ERR: ${e}`);
  }
  if (!report.ok) process.exit(1);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
