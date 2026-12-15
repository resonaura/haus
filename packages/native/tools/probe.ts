/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/**
 * Toolchain compatibility probe (Phase 78 §5.1). For every C++ compiler it finds — the host
 * compilers on PATH, `HAUS_PROBE_CXX`, and the ESP-IDF cross compilers under `.cache/nano` — it
 * records the version, accepted standard modes, standard library, feature-test macros, whether
 * the embedded profile (C++23, no exceptions, no RTTI) compiles the constructs the native core
 * uses, LTO, and whether `extern "C"` symbols stay unmangled. `--require` fails when a found
 * toolchain misses the C++23 baseline. Nothing is assumed from a version number.
 */

import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

interface Toolchain {
  readonly id: string;
  readonly cxx: string;
  /** Target flags ESP-IDF passes for the chip (architecture and ABI). */
  readonly flags: readonly string[];
  readonly cross: boolean;
}

/** ESP-IDF 5.5 chip flags (`components/riscv`/`xtensa` toolchain files). */
const ESP_TARGETS: ReadonlyArray<{ id: string; compiler: string; flags: readonly string[] }> = [
  { id: 'esp32', compiler: 'xtensa-esp32-elf-g++', flags: ['-mlongcalls'] },
  { id: 'esp32s3', compiler: 'xtensa-esp32s3-elf-g++', flags: ['-mlongcalls'] },
  {
    id: 'esp32p4',
    compiler: 'riscv32-esp-elf-g++',
    flags: ['-march=rv32imafc_zicsr_zifencei_xesppie', '-mabi=ilp32f'],
  },
  ...['esp32c5', 'esp32c6', 'esp32h2'].map((id) => ({
    id,
    compiler: 'riscv32-esp-elf-g++',
    flags: ['-march=rv32imac_zicsr_zifencei', '-mabi=ilp32'],
  })),
];

const MACROS = [
  '__cplusplus',
  '__GNUC__',
  '__GNUC_MINOR__',
  '__clang_major__',
  '_GLIBCXX_RELEASE',
  '_LIBCPP_VERSION',
  '__cpp_concepts',
  '__cpp_consteval',
  '__cpp_constexpr',
  '__cpp_if_consteval',
  '__cpp_explicit_this_parameter',
  '__cpp_pack_indexing',
  '__cpp_impl_reflection',
  '__cpp_exceptions',
  '__cpp_rtti',
  '__cpp_lib_expected',
  '__cpp_lib_span',
  '__cpp_lib_concepts',
  '__cpp_lib_bit_cast',
  '__cpp_lib_byteswap',
  '__cpp_lib_to_underlying',
  '__cpp_lib_unreachable',
  '__cpp_lib_ranges',
  '__cpp_lib_format',
  '__cpp_lib_print',
  '__cpp_lib_inplace_vector',
  '__cpp_lib_atomic_ref',
  '__GCC_ATOMIC_INT_LOCK_FREE',
  '__GCC_ATOMIC_LLONG_LOCK_FREE',
] as const;

const HEADERS = ['version', 'expected', 'span', 'concepts', 'atomic', 'bit', 'utility', 'array'];

/** What the native core relies on, compiled with the embedded profile flags. */
const EMBEDDED_PROFILE = `
#include <array>
#include <atomic>
#include <bit>
#include <concepts>
#include <cstdint>
#include <expected>
#include <span>
#include <string_view>
#include <utility>
enum class Lane : std::uint8_t { control, state };
template <std::unsigned_integral T> consteval T bits() { return sizeof(T) * 8; }
static_assert(bits<std::uint32_t>() == 32);
struct Pool { std::array<std::uint16_t, 8> slots{}; std::atomic<std::uint32_t> used{0}; };
std::expected<std::uint32_t, Lane> sum(std::span<const std::uint16_t> in, std::string_view tag) {
  if (tag.empty()) return std::unexpected(Lane::control);
  std::uint32_t total = 0;
  for (auto v : in) total += v;
  if consteval { return total; }
  return std::byteswap(std::byteswap(total)) + std::to_underlying(Lane::state);
}
extern "C" int haus_probe_entry(void) {
  static Pool pool;
  pool.used.fetch_add(1, std::memory_order_relaxed);
  auto r = sum(std::span<const std::uint16_t>(pool.slots), "x");
  return r ? static_cast<int>(*r) : -1;
}
`;

function run(command: string, args: readonly string[], input?: string) {
  const result = spawnSync(command, args, { encoding: 'utf8', input, timeout: 60_000 });
  return { ok: result.status === 0, out: `${result.stdout ?? ''}${result.stderr ?? ''}` };
}

function onPath(name: string): string | undefined {
  const found = spawnSync(process.platform === 'win32' ? 'where' : 'which', [name], {
    encoding: 'utf8',
  });
  return found.status === 0 ? found.stdout.split(/\r?\n/)[0]?.trim() || undefined : undefined;
}

/** Homebrew GCC on macOS needs the SDK as sysroot once the OS is newer than its build host. */
function hostFlags(cxx: string): string[] {
  if (process.platform !== 'darwin' || !/\bGCC\b/.test(run(cxx, ['--version']).out)) return [];
  const sdk = run('xcrun', ['--show-sdk-path']).out.trim();
  return sdk ? ['--sysroot', sdk] : [];
}

function toolchains(): Toolchain[] {
  const found = new Map<string, Toolchain>();
  const add = (id: string, cxx: string, flags: readonly string[], cross: boolean) => {
    // `c++`, `g++` and `clang++` are often one compiler; ESP chips share configurations.
    const key = `${cross ? cxx : run(cxx, ['--version']).out.split('\n')[0]} ${flags.join(' ')}`;
    const existing = found.get(key);
    if (existing) {
      if (cross) found.set(key, { ...existing, id: `${existing.id}/${id}` });
      return;
    }
    found.set(key, { id, cxx, flags, cross });
  };
  const extra = (process.env.HAUS_PROBE_CXX ?? '').split(/[;,]/).filter(Boolean);
  for (const name of ['c++', 'g++', 'clang++', ...extra]) {
    const path = name.includes('/') || name.includes('\\') ? name : onPath(name);
    if (path && existsSync(path)) add(`host:${basename(name)}`, path, hostFlags(path), false);
  }
  const tools = join(repo, '.cache/nano/tools/tools');
  for (const family of ['xtensa-esp-elf', 'riscv32-esp-elf']) {
    const base = join(tools, family);
    if (!existsSync(base)) continue;
    for (const version of readdirSync(base)) {
      const bin = join(base, version, family, 'bin');
      for (const target of ESP_TARGETS) {
        const cxx = join(bin, target.compiler);
        if (existsSync(cxx)) add(target.id, cxx, target.flags, true);
      }
    }
  }
  return [...found.values()];
}

function macros(tc: Toolchain, std: string, dir: string): Record<string, string> | undefined {
  const source = join(dir, 'macros.cpp');
  writeFileSync(
    source,
    HEADERS.map((h) => `#if __has_include(<${h}>)\n#include <${h}>\n#endif`).join('\n'),
  );
  const result = run(tc.cxx, [...tc.flags, `-std=${std}`, '-dM', '-E', source]);
  if (!result.ok) return undefined;
  const values: Record<string, string> = {};
  for (const line of result.out.split('\n')) {
    const match = /^#define (\S+) (.+)$/.exec(line.trim());
    if (match && (MACROS as readonly string[]).includes(match[1])) values[match[1]] = match[2];
  }
  return values;
}

function probe(tc: Toolchain, dir: string) {
  const version = run(tc.cxx, ['--version']).out.split('\n')[0]?.trim() ?? 'unknown';
  const modes = ['c++20', 'c++23', 'c++2c'].filter((std) => macros(tc, std, dir) !== undefined);
  const features = macros(tc, 'c++23', dir) ?? {};
  const latest = modes.includes('c++2c') ? (macros(tc, 'c++2c', dir) ?? {}) : {};
  const profileSource = join(dir, 'profile.cpp');
  writeFileSync(profileSource, EMBEDDED_PROFILE);
  const object = join(dir, 'profile.o');
  const embedded = run(tc.cxx, [
    ...tc.flags,
    '-std=c++23',
    '-fno-exceptions',
    '-fno-rtti',
    '-Os',
    '-Wall',
    '-Wextra',
    '-Werror',
    '-c',
    profileSource,
    '-o',
    object,
  ]);
  const lto = run(tc.cxx, [
    ...tc.flags,
    '-std=c++23',
    '-flto',
    '-c',
    profileSource,
    '-o',
    join(dir, 'lto.o'),
  ]);
  const nm = tc.cross ? tc.cxx.replace(/g\+\+$/, 'nm') : 'nm';
  const symbols = embedded.ok ? run(nm, [object]).out : '';
  return {
    id: tc.id,
    compiler: tc.cxx.startsWith(repo) ? tc.cxx.slice(repo.length + 1) : basename(tc.cxx),
    version,
    flags: tc.flags,
    modes,
    features,
    cxx26: Object.fromEntries(
      ['__cplusplus', '__cpp_pack_indexing', '__cpp_lib_inplace_vector', '__cpp_impl_reflection']
        .filter((name) => latest[name] !== undefined)
        .map((name) => [name, latest[name]]),
    ),
    embeddedProfile: embedded.ok ? 'ok' : embedded.out.split('\n').slice(0, 6).join('\n'),
    lto: lto.ok,
    cAbi: /\b_?haus_probe_entry\b/.test(symbols),
  };
}

/** The C++23 baseline every toolchain that builds the native core must meet. */
function baselineGaps(report: ReturnType<typeof probe>): string[] {
  const gaps: string[] = [];
  if (!report.modes.includes('c++23')) gaps.push('-std=c++23 rejected');
  for (const name of ['__cpp_lib_expected', '__cpp_lib_span', '__cpp_concepts', '__cpp_consteval'])
    if (report.features[name] === undefined) gaps.push(`${name} missing`);
  if (report.embeddedProfile !== 'ok') gaps.push('embedded profile does not compile');
  if (!report.cAbi) gaps.push('extern "C" symbol not found');
  return gaps;
}

const dir = mkdtempSync(join(tmpdir(), 'haus-probe-'));
try {
  const reports = toolchains().map((tc) => probe(tc, dir));
  console.log(JSON.stringify(reports, null, 2));
  if (process.argv.includes('--require')) {
    const failures = reports.flatMap((r) =>
      baselineGaps(r).map((gap) => `${r.id} (${r.version}): ${gap}`),
    );
    if (reports.length === 0) failures.push('no C++ toolchain found');
    if (failures.length > 0) {
      console.error(`C++23 baseline not met:\n  ${failures.join('\n  ')}`);
      process.exitCode = 1;
    }
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
