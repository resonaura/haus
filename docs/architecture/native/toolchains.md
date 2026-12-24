# Native toolchain matrix

Phase 78 §5.1. Measured by `node packages/native/tools/probe.ts`, which preprocesses the standard
headers for feature-test macros and compiles the native core's embedded profile (C++23,
`-fno-exceptions`, `-fno-rtti`, `-Os`, warnings as errors: `enum class`, concepts, `consteval`,
`if consteval`, `std::expected`, `std::span`, `std::array`, `std::atomic`, `std::byteswap`,
`std::to_underlying`, `extern "C"`) for every compiler it finds. `--require` fails when a found
toolchain misses the C++23 baseline; `build.yml` `nano-images` runs it on Linux with every ESP-IDF
cross compiler the job bootstraps.

## Observed 2026-12-14

| Toolchain        | Compiler                                                                  | Library      | Modes                | Embedded profile | LTO | `extern "C"` |
| ---------------- | ------------------------------------------------------------------------- | ------------ | -------------------- | ---------------- | --- | ------------ |
| macOS arm64 host | Apple clang 21.0.0                                                        | libc++ 22.1  | c++20, c++23, c++2c  | ok               | yes | unmangled    |
| macOS arm64 host | Homebrew clang 23.1.7                                                     | libc++ 23.1  | c++20, c++23, c++2c  | ok               | yes | unmangled    |
| ESP32, ESP32-S3  | `xtensa-esp32{,s3}-elf-g++` 14.2.0 (esp-14.2.0_20260121)                  | libstdc++ 14 | c++20, c++23, c++2c  | ok               | yes | unmangled    |
| ESP32-P4         | `riscv32-esp-elf-g++` 14.2.0, `rv32imafc_zicsr_zifencei_xesppie`/`ilp32f` | libstdc++ 14 | c++20, c++23, c++2c  | ok               | yes | unmangled    |
| ESP32-C5, C6, H2 | `riscv32-esp-elf-g++` 14.2.0, `rv32imac_zicsr_zifencei`/`ilp32`           | libstdc++ 14 | c++20, c++23, c++2c  | ok               | yes | unmangled    |
| Linux x64        | Ubuntu 24.04 GCC (CI `nano-images`)                                       | libstdc++    | from the job summary | —                | —   | —            |

Feature-test macros in C++23 mode, identical on every toolchain above unless noted:
`__cpp_lib_expected` 202211, `__cpp_lib_span` 202002, `__cpp_concepts` 202002,
`__cpp_consteval` 202211, `__cpp_constexpr` 202211, `__cpp_if_consteval` 202106,
`__cpp_explicit_this_parameter` 202110, `__cpp_lib_byteswap` 202110,
`__cpp_lib_to_underlying` 202102, `__cpp_lib_unreachable` 202202, `__cpp_lib_bit_cast` 201806,
`__cpp_lib_atomic_ref` 201806, `__cpp_lib_format` 202110, `__cpp_lib_print` (libc++ 202207,
libstdc++ 202211).

## What this decides

- **C++23 is the baseline** on every measured host and ESP target, including `std::expected`
  under `-fno-exceptions`.
- **No C++26 dependency.** `-std=c++2c` is accepted everywhere, but GCC 14 has neither pack
  indexing nor `std::inplace_vector`, and no toolchain defines `__cpp_impl_reflection`. Use C++26
  features only behind their feature-test macro with a C++23 fallback.
- **32-bit atomics only in shared code.** `__GCC_ATOMIC_LLONG_LOCK_FREE` is 1 ("sometimes") on
  Xtensa and RV32 targets, so 64-bit atomics may fall back to library locks; the hosts report 2.
- **Exceptions and RTTI** are on by default in every compiler driver. ESP-IDF turns both off
  unless `CONFIG_COMPILER_CXX_EXCEPTIONS`/`CONFIG_COMPILER_CXX_RTTI` are set, and no Haus
  `sdkconfig` sets them; the embedded profile compiles without them on all targets.

## Known toolchain defects

- Homebrew GCC 15.1.0 (built for macOS 15) on macOS 27: needs `--sysroot "$(xcrun
--show-sdk-path)"` to find `stdint.h` (the probe adds it), and then cannot assemble because it
  passes `-mmacosx-version-min=18.0`, which the system assembler rejects. Use clang on macOS.

## Not measured yet

Windows (MSVC, clang-cl), macOS x64 and Linux arm64 hosts, and an optional WASM toolchain: the
probe finds only GCC/clang drivers, and no CI job runs it on those hosts yet.
