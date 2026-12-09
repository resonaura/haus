/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { auditZeroedRdataRelocs } from './pe/reloc-audit.mjs';

const DEFAULT_WIN2K_BINARY = resolve(
  import.meta.dirname,
  '..',
  'apps/desktop/out/gpui-legacy/haus-desktop-win2k.exe',
);
const DEFAULT_EXPORTS_PATH = resolve(
  import.meta.dirname,
  '..',
  'packages/gpui/vendor/gpuix/packages/host-legacy/resources/xp-pe-exports.json.gz',
);

const IMAGE_FILE_MACHINE_I386 = 0x014c;
const IMAGE_FILE_MACHINE_AMD64 = 0x8664;
const IMAGE_FILE_LARGE_ADDRESS_AWARE = 0x0020;
const IMAGE_FILE_DLL = 0x2000;
const PE32_MAGIC = 0x010b;
const PE32PLUS_MAGIC = 0x020b;

const EXPLICITLY_FORBIDDEN_DLLS = new Set([
  'd3d9.dll',
  'opengl32.dll',
  'dwmapi.dll',
  'shcore.dll',
  'd3d11.dll',
  'dxgi.dll',
  'dwrite.dll',
  'dcomp.dll',
  'bcrypt.dll',
  'bcryptprimitives.dll',
  'combase.dll',
  'uiautomationcore.dll',
  'ucrtbase.dll',
  'progwrp.dll',
]);

const WIN2K_FORBIDDEN_DLLS = new Set(['uxtheme.dll', 'wtsapi32.dll']);

const WIN2K_FORBIDDEN_EXPORTS = new Set([
  'kernel32.dll!getmodulehandleexw',
  'kernel32.dll!getmodulehandleexa',
  'kernel32.dll!heapsetinformation',
  'kernel32.dll!attachconsole',
  'advapi32.dll!credreadw',
  'advapi32.dll!credwritew',
  'advapi32.dll!creddeletew',
  'advapi32.dll!credfree',
  'shell32.dll!shopenfolderandselectitems',
  'ws2_32.dll!getaddrinfow',
  'ws2_32.dll!freeaddrinfow',
  'ws2_32.dll!getaddrinfo',
  'ws2_32.dll!freeaddrinfo',
  'wtsapi32.dll!wtsregistersessionnotification',
]);

const FORBIDDEN_DLL_PREFIXES = ['api-ms-win-', 'ext-ms-win-', 'vcruntime140', 'msvcp140'];

const IA32_FORBIDDEN_RE =
  /\b(?:xmm\d+|ymm\d+|zmm\d+|movss|movsd|movaps|movups|movdqa|movdqu|movlpd|movhpd|movlps|movhps|addss|subss|mulss|divss|addsd|subsd|mulsd|divsd|addps|addpd|subps|subpd|mulps|mulpd|divps|divpd|sqrtss|sqrtsd|sqrtps|sqrtpd|xorps|xorpd|andps|andpd|orps|orpd|pxor|pand|por|padd|psub|pmul|pshuf|pcmpeq|pcmpgt|pmovmskb|cvtsi2sd|cvtsi2ss|cvtsd2si|cvtss2si|cvttsd2si|cvttss2si|cvtsd2ss|cvtss2sd|ucomisd|ucomiss|comisd|comiss|ldmxcsr|stmxcsr|sfence|lfence|mfence)\b/i;

const IA32_STRING_MOVSD_RE = /^(?:rep[nez]*\s+)?movsd(?:\s+dword\b|\s*$)/i;

const SSE2_PLUS_FORBIDDEN_RE =
  /\b(?:ymm\d+|zmm\d+|vmov|vadd|vmul|vxor|vpadd|vpxor|vpcmpeq|aesenc|aesdec|pclmul|sha1|sha256|popcnt|lzcnt|tzcnt|bmi|andn|bextr|blsi|blsr|pmaddubsw|pshufb|palignr|pblend|ptest|roundsd|roundss|crc32|movbe|fma)\b/i;

const CPUID_GUARDED_FN_RE =
  /aws_lc|CRYPTO_|aes_|gcm_|sha256_|sha512_|sha1_|chacha|poly1305|x25519|ecp_|p256_|bn_|md5_|mlkem|kyber|vpaes|bsaes|__isa_available|__CheckForDebuggerJustMyCode|_intel_fast|memcpy|memmove|memset/i;

function parseArgs(argv) {
  const opts = {
    binary: null,
    target: 'xp',
    allowConsole: false,
    isaProfile: null,
    exportsPath: DEFAULT_EXPORTS_PATH,
    json: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--target') opts.target = argv[++i] ?? 'xp';
    else if (arg === '--allow-console') opts.allowConsole = true;
    else if (arg === '--isa-profile') opts.isaProfile = argv[++i] ?? 'sse2';
    else if (arg === '--exports') opts.exportsPath = resolve(argv[++i] ?? '');
    else if (arg === '--json') opts.json = true;
    else if (!arg.startsWith('-')) opts.binary = resolve(arg);
    else throw new Error(`Unknown flag: ${arg}`);
  }
  if (opts.target !== 'xp' && opts.target !== 'win2k' && opts.target !== 'win2k-i586') {
    throw new Error(`Unsupported --target ${opts.target}; expected xp, win2k, or win2k-i586.`);
  }
  const isWin2k = opts.target === 'win2k' || opts.target === 'win2k-i586';
  opts.isaProfile ??= isWin2k ? 'ia32' : 'sse2';
  if (!opts.binary && isWin2k) {
    opts.binary = DEFAULT_WIN2K_BINARY;
  }
  if (!opts.binary) {
    throw new Error(
      'Usage: node scripts/verify-pe-xp.mjs <path-to-pe> [--target xp|win2k|win2k-i586] [--allow-console] [--isa-profile sse2|ia32|skip] [--json]',
    );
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

function parsePe(buf) {
  if (buf.length < 0x40 || buf.readUInt16LE(0) !== 0x5a4d) {
    throw new Error('Not a valid MZ/PE executable (missing DOS MZ signature).');
  }
  const peOffset = buf.readUInt32LE(0x3c);
  if (peOffset + 24 > buf.length || buf.readUInt32LE(peOffset) !== 0x00004550) {
    throw new Error('Invalid PE signature (missing PE\\0\\0).');
  }

  const coffOff = peOffset + 4;
  const machine = buf.readUInt16LE(coffOff);
  const sectionCount = buf.readUInt16LE(coffOff + 2);
  const optHeaderSize = buf.readUInt16LE(coffOff + 16);
  const characteristics = buf.readUInt16LE(coffOff + 18);

  const optOff = coffOff + 20;
  const magic = buf.readUInt16LE(optOff);
  const isPe32Plus = magic === PE32PLUS_MAGIC;
  if (magic !== PE32_MAGIC && !isPe32Plus) {
    throw new Error(`Unsupported PE OptionalHeader magic: 0x${magic.toString(16)}`);
  }

  const majorOsVersion = buf.readUInt16LE(optOff + 40);
  const minorOsVersion = buf.readUInt16LE(optOff + 42);
  const majorSubsystemVersion = buf.readUInt16LE(optOff + 48);
  const minorSubsystemVersion = buf.readUInt16LE(optOff + 50);
  const subsystem = buf.readUInt16LE(optOff + 68);
  const numRvaAndSizes = buf.readUInt32LE(optOff + (isPe32Plus ? 108 : 92));
  const dataDirOff = optOff + (isPe32Plus ? 112 : 96);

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

  const imports = parseImportDirectory(buf, dataDirs[1], sections, isPe32Plus);
  const delayImports = parseDelayImports(buf, dataDirs[13], sections);
  const tlsDir = dataDirs[9] ?? { rva: 0, size: 0 };

  return {
    machine,
    isPe32Plus,
    isDll: (characteristics & IMAGE_FILE_DLL) !== 0,
    largeAddressAware: (characteristics & IMAGE_FILE_LARGE_ADDRESS_AWARE) !== 0,
    majorOsVersion,
    minorOsVersion,
    majorSubsystemVersion,
    minorSubsystemVersion,
    subsystem,
    tlsDir,
    imports,
    delayImports,
  };
}

function parseImportDirectory(buf, dir, sections, isPe32Plus) {
  const result = [];
  if (!dir || dir.rva === 0) return result;
  let off = rvaToOffset(dir.rva, sections);
  if (off < 0) return result;

  while (off + 20 <= buf.length) {
    const origFirstThunk = buf.readUInt32LE(off);
    const nameRva = buf.readUInt32LE(off + 12);
    const firstThunk = buf.readUInt32LE(off + 16);
    if (origFirstThunk === 0 && nameRva === 0 && firstThunk === 0) break;

    const dllName = readCString(buf, rvaToOffset(nameRva, sections)).toLowerCase();
    const thunkRva = origFirstThunk !== 0 ? origFirstThunk : firstThunk;
    const symbols = [];
    let thunkOff = rvaToOffset(thunkRva, sections);
    const step = isPe32Plus ? 8 : 4;

    while (thunkOff >= 0 && thunkOff + step <= buf.length) {
      if (isPe32Plus) {
        const val = buf.readBigUInt64LE(thunkOff);
        if (val === 0n) break;
        if ((val & (1n << 63n)) !== 0n) {
          symbols.push({ kind: 'ordinal', ordinal: Number(val & 0xffffn) });
        } else {
          const hintOff = rvaToOffset(Number(val & 0x7fffffffn), sections);
          symbols.push({ kind: 'name', name: readCString(buf, hintOff + 2) });
        }
      } else {
        const val = buf.readUInt32LE(thunkOff);
        if (val === 0) break;
        if ((val & 0x80000000) !== 0) {
          symbols.push({ kind: 'ordinal', ordinal: val & 0xffff });
        } else {
          const hintOff = rvaToOffset(val, sections);
          symbols.push({ kind: 'name', name: readCString(buf, hintOff + 2) });
        }
      }
      thunkOff += step;
    }

    result.push({ dll: dllName, symbols });
    off += 20;
  }
  return result;
}

function parseDelayImports(buf, dir, sections) {
  const result = [];
  if (!dir || dir.rva === 0) return result;
  let off = rvaToOffset(dir.rva, sections);
  if (off < 0) return result;
  while (off + 32 <= buf.length) {
    const attrs = buf.readUInt32LE(off);
    const nameRva = buf.readUInt32LE(off + 4);
    if (attrs === 0 && nameRva === 0) break;
    if ((attrs & 1) !== 0) {
      const nameOff = rvaToOffset(nameRva, sections);
      if (nameOff >= 0) result.push(readCString(buf, nameOff).toLowerCase());
    }
    off += 32;
  }
  return result;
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

function auditIsa(binaryPath, isaProfile, errors, warnings) {
  if (isaProfile === 'skip') return { status: 'skipped' };
  const objdump = findObjdump();
  if (!objdump) {
    const msg = 'ISA scan unavailable: neither llvm-objdump nor objdump found on PATH.';
    if (isaProfile === 'ia32') errors.push(`[ISA TOOL MISSING] ${msg}`);
    else warnings.push(msg);
    return { status: 'skipped-no-objdump' };
  }
  const proc = spawnSync(objdump, ['-d', '--no-show-raw-insn', binaryPath], {
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
  });
  if (proc.status !== 0) {
    const msg = `ISA scan failed (${objdump} exit ${proc.status}): ${proc.stderr.trim()}`;
    if (isaProfile === 'ia32') errors.push(`[ISA SCAN ERROR] ${msg}`);
    else warnings.push(msg);
    return { status: 'error' };
  }

  let currentFn = '<unknown>';
  let instructionCount = 0;
  let ia32TotalHits = 0;
  const unguardedHits = [];
  let guardedHits = 0;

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

    if (isaProfile === 'ia32' && IA32_FORBIDDEN_RE.test(insn) && !IA32_STRING_MOVSD_RE.test(insn)) {
      ia32TotalHits++;
      if (unguardedHits.length < 25) unguardedHits.push(`${currentFn}: ${insn}`);
    } else if (isaProfile === 'sse2' && SSE2_PLUS_FORBIDDEN_RE.test(insn)) {
      if (CPUID_GUARDED_FN_RE.test(currentFn)) {
        guardedHits++;
      } else if (unguardedHits.length < 25) {
        unguardedHits.push(`${currentFn}: ${insn}`);
      }
    }
  }

  if (unguardedHits.length > 0) {
    if (isaProfile === 'ia32') {
      errors.push(
        `[ISA VIOLATION: ia32] Found ${ia32TotalHits} SSE/SSE2/AVX instruction(s) (showing first ${unguardedHits.length}):\n  - ${unguardedHits.join('\n  - ')}`,
      );
    } else {
      warnings.push(
        `[ISA WARNING: sse2] Found ${unguardedHits.length} post-SSE2 instruction(s) outside recognized CPUID-guarded names (verify symbol/CPUID guards):\n  - ${unguardedHits.slice(0, 10).join('\n  - ')}`,
      );
    }
  }
  return {
    status: 'scanned',
    tool: objdump,
    instructionCount,
    guardedHits,
    ia32TotalHits,
    unguardedSampleCount: unguardedHits.length,
  };
}

function verifyPe(opts) {
  const buf = readFileSync(opts.binary);
  const pe = parsePe(buf);
  const allowlistRaw = gunzipSync(readFileSync(opts.exportsPath)).toString('utf8');
  const allowlist = JSON.parse(allowlistRaw);

  const errors = [];
  const warnings = [];

  if (pe.machine !== IMAGE_FILE_MACHINE_I386 && pe.machine !== IMAGE_FILE_MACHINE_AMD64) {
    errors.push(`Unsupported PE machine 0x${pe.machine.toString(16)}; expected i386 or AMD64.`);
  }
  const isX86 = pe.machine === IMAGE_FILE_MACHINE_I386;
  const isWin2k = opts.target === 'win2k' || opts.target === 'win2k-i586';
  if (isWin2k && !isX86) {
    errors.push('[PE MACHINE] Windows 2000 SP4 requires 32-bit x86 (IMAGE_FILE_MACHINE_I386).');
  }
  const expectedMinor = !isX86 ? 2 : isWin2k ? 0 : 1;

  if (pe.majorSubsystemVersion !== 5 || pe.minorSubsystemVersion !== expectedMinor) {
    errors.push(
      `[PE SUBSYSTEM] Expected subsystem version 5.0${expectedMinor}, got ${pe.majorSubsystemVersion}.${String(pe.minorSubsystemVersion).padStart(2, '0')}.`,
    );
  }
  if (pe.majorOsVersion > 5 || (pe.majorOsVersion === 5 && pe.minorOsVersion > expectedMinor)) {
    errors.push(
      `[PE OS VERSION] Expected OS version <= 5.0${expectedMinor}, got ${pe.majorOsVersion}.${String(pe.minorOsVersion).padStart(2, '0')}.`,
    );
  }
  if (!pe.isDll && pe.subsystem !== 2 && !(opts.allowConsole && pe.subsystem === 3)) {
    errors.push(
      `[PE SUBSYSTEM TYPE] Expected WINDOWS_GUI (2)${opts.allowConsole ? ' or WINDOWS_CUI (3)' : ''}, got ${pe.subsystem}.`,
    );
  }
  if (!pe.isDll && isX86 && !pe.largeAddressAware) {
    errors.push('[PE HEADER] Missing IMAGE_FILE_LARGE_ADDRESS_AWARE flag on x86 executable.');
  }
  if (pe.isDll && (pe.tlsDir.rva !== 0 || pe.tlsDir.size !== 0)) {
    errors.push(
      `[XP TLS DLL BUG] Auxiliary DLL has non-empty .tls directory (RVA=0x${pe.tlsDir.rva.toString(16)}, Size=${pe.tlsDir.size}); LoadLibrary fails on XP/2003.`,
    );
  }

  for (const dll of pe.delayImports) {
    if (dll === 'progwrp.dll') {
      errors.push('[LICENSE VIOLATION] Proprietary progwrp.dll found in delay-load imports.');
    }
  }

  const exportDb = isWin2k
    ? allowlist.x86_5_0_2195
    : isX86
      ? allowlist.x86_5_1_2600
      : allowlist.x64_5_2_3790;
  const targetLabel = isWin2k ? 'Win2000 SP4' : 'XP SP3';
  let totalImportedSymbols = 0;

  for (const imp of pe.imports) {
    totalImportedSymbols += imp.symbols.length;
    const isForbiddenPrefix = FORBIDDEN_DLL_PREFIXES.some((p) => imp.dll.startsWith(p));
    if (
      EXPLICITLY_FORBIDDEN_DLLS.has(imp.dll) ||
      isForbiddenPrefix ||
      (isWin2k && WIN2K_FORBIDDEN_DLLS.has(imp.dll))
    ) {
      errors.push(`[FORBIDDEN STATIC DLL] ${imp.dll} (${imp.symbols.length} symbol(s))`);
      continue;
    }
    const dllExports = exportDb[imp.dll];
    if (!dllExports) {
      errors.push(
        `[UNALLOWLISTED STATIC DLL] ${imp.dll} is not in stock ${targetLabel} allowlist.`,
      );
      continue;
    }
    const nameSet = new Set(dllExports.names);
    const ordinalSet = new Set(dllExports.ordinals);
    for (const sym of imp.symbols) {
      if (sym.kind === 'name') {
        const key = `${imp.dll}!${sym.name.toLowerCase()}`;
        if (isWin2k && WIN2K_FORBIDDEN_EXPORTS.has(key)) {
          errors.push(`[FORBIDDEN XP+ EXPORT FOR WIN2K] ${imp.dll}!${sym.name}`);
        } else if (!nameSet.has(sym.name)) {
          errors.push(`[MISSING ${targetLabel.toUpperCase()} EXPORT] ${imp.dll}!${sym.name}`);
        }
      } else if (sym.kind === 'ordinal' && !ordinalSet.has(sym.ordinal)) {
        errors.push(`[MISSING ${targetLabel.toUpperCase()} ORDINAL] ${imp.dll}!#${sym.ordinal}`);
      }
    }
  }

  auditZeroedRdataRelocs(buf, errors);
  const isa = auditIsa(opts.binary, opts.isaProfile, errors, warnings);

  return {
    ok: errors.length === 0,
    binary: opts.binary,
    arch: isX86 ? 'x86' : 'x64',
    kind: pe.isDll ? 'dll' : 'exe',
    subsystemVersion: `${pe.majorSubsystemVersion}.${String(pe.minorSubsystemVersion).padStart(2, '0')}`,
    osVersion: `${pe.majorOsVersion}.${String(pe.minorOsVersion).padStart(2, '0')}`,
    subsystem: pe.subsystem,
    largeAddressAware: pe.largeAddressAware,
    tlsDirectorySize: pe.tlsDir.size,
    staticDlls: pe.imports.map((i) => ({ dll: i.dll, count: i.symbols.length })),
    delayDlls: pe.delayImports,
    totalImportedSymbols,
    isa,
    warnings,
    errors,
  };
}

try {
  const opts = parseArgs(process.argv.slice(2));
  const report = verifyPe(opts);
  if (opts.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    const tag = report.ok ? 'PASS' : 'FAIL';
    const label = opts.target === 'xp' ? 'PE XP Audit' : 'PE Win2K i586 Audit';
    console.log(
      `[${tag}] ${label}: ${report.binary} (${report.arch} ${report.kind}, subsystem ${report.subsystemVersion}, LAA=${report.largeAddressAware})`,
    );
    console.log(
      `  Static IAT: ${report.staticDlls.length} DLL(s), ${report.totalImportedSymbols} symbol(s): ${report.staticDlls.map((d) => `${d.dll}(${d.count})`).join(', ')}`,
    );
    if (report.delayDlls.length > 0) {
      console.log(`  Delay-load DLLs: ${report.delayDlls.join(', ')}`);
    }
    console.log(`  ISA Audit (${opts.isaProfile}): ${report.isa.status}`);
    for (const w of report.warnings) console.warn(`  WARN: ${w}`);
    for (const e of report.errors) console.error(`  ERR: ${e}`);
  }
  if (!report.ok) process.exit(1);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
