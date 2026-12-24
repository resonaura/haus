# Build hosts and platform support

Phase 78 §55. What each part of Haus builds, cross-compiles, runs, tests and emulates on, with
the evidence behind every claim. "CI" names the workflow and job that does it; "owner host" means
it was observed on the maintainer's macOS arm64 machine; anything else is marked as a route or as
not verified. A workaround (WSL2, a container) is never counted as native support.

GitHub-hosted runners in use: `ubuntu-24.04`, `ubuntu-24.04-arm`, `windows-2025`,
`windows-11-arm`, `windows-2022`, `macos-15` (arm64), `macos-15-intel`, `macos-26` (arm64). The
repository is public, so these runners cost nothing; no paid capacity is used.

## Every build host

`build.yml` `desktop` runs on all six host pairs (macOS arm64/x64, Windows x64/arm64, Linux
x64/arm64): frozen `pnpm install`, `scripts/check-portability.ts` and the `packages/core` tests,
then the Desktop package. `check` (Linux x64) runs the full `pnpm check` in
parts, each on its own machine.

`scripts/check-portability.ts` (part of `pnpm rules:check`) fails the build on tracked paths that
collide on case-insensitive filesystems, Windows-reserved or invalid names, symlinks, paths over
200 characters, owner home paths (`/Users/<name>/`, `C:\Users\<name>\`) outside docs and tests,
and package scripts that need a POSIX shell.

## Matrix

| Part                            | Native build host                                                                 | Cross-compilation                                                                                                                 | Runtime                                                                         | Tests                                                                               | Emulator                                                                                 |
| ------------------------------- | --------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Workspace (TypeScript)          | All six pairs (CI `desktop`); full check on Linux x64 (CI `check`) and owner host | —                                                                                                                                 | Node 26 on all six                                                              | Full suite: Linux x64 CI, owner host. Core tests: all six (CI `desktop`)            | —                                                                                        |
| Desktop (Electron)              | All six pairs (CI `desktop`)                                                      | Linux `rpm`, `pacman`, `tar.gz` packaged on Ubuntu                                                                                | Packages for the six pairs; Fedora/RHEL and Arch installs **not verified**      | Windows HWND bridge check (CI `desktop`, Windows)                                   | —                                                                                        |
| GPUIX preview                   | macOS arm64/x64, Linux arm64 (CI `gpui-preview`)                                  | —                                                                                                                                 | Same                                                                            | Screenshot checks; macOS legs fail until `@kgx/native` ships a `test-support` build | —                                                                                        |
| Legacy Windows (XP–7, 2000, 95) | Windows x64 (CI `gpui-legacy-windows`)                                            | x86, x64, i586 from `windows-2022`; macOS route in `apps/desktop/scripts/gpui/legacy/cross-env.ts` (LLVM, **not verified** in CI) | Legacy Windows                                                                  | Linux host and D3D9 VM tests                                                        | —                                                                                        |
| Hub image                       | Linux x64 and arm64, native on each (CI `helper.yml`)                             | —                                                                                                                                 | Debian bookworm (glibc) containers; Raspberry Pi OS 64-bit uses the arm64 image | Hub suite on Linux x64 (CI `check`, `helper.yml`)                                   | —                                                                                        |
| NVR image                       | Linux x64 and arm64 (CI `nvr.yml`)                                                | —                                                                                                                                 | Same                                                                            | Linux x64 and arm64 (CI `nvr.yml` `test`)                                           | —                                                                                        |
| Mobile                          | JS bundles on Linux x64 (CI `mobile`)                                             | iOS native modules on `macos-26`, Android native on Ubuntu (CI `mobile-audio-native.yml`)                                         | iOS, Android                                                                    | Mobile unit tests in the workspace suite                                            | Simulator use is manual                                                                  |
| Firmware (ESP-IDF)              | Linux x64 (CI `firmware.yml`, `build.yml` `nano-images`); owner host              | ESP32, S3, P4, C5, C6, H2 targets from those hosts                                                                                | ESP32 family                                                                    | C11 host fixtures: Linux x64 (CI `nano-dev`), owner host                            | `esp-emu`: macOS arm64 (owner host), Linux x64/arm64 (pinned download); QEMU via ESP-IDF |

Alpine/musl: no Haus image or package targets musl today; the Hub image is glibc-based. Not
claimed.

## Firmware hosts in detail

`pnpm nano bootstrap` clones ESP-IDF `v5.5.4` and ESP-Hosted `v3.1.0` at pinned commits, checks
the ESP-IDF tool manifest's SHA-256 and installs the toolchains through `idf_tools.py`, which
verifies each archive's hash (`firmware/nano/sdk-lock.json`). `pnpm nano emulator` downloads the
pinned `esp-emu` 1.5.0 build for the host and checks its SHA-256 against the lock.

- **Linux x64:** observed in CI (`ubuntu:24.04` container).
- **macOS arm64:** observed on the owner host (builds, `esp-emu`, C11 fixtures with
  `CPATH`/`LIBRARY_PATH` pointing at Homebrew OpenSSL).
- **Linux arm64, macOS x64:** ESP-IDF publishes toolchains for both; **not verified** here.
  `esp-emu` 1.5.0 has no macOS x64 build.
- **Windows x64/arm64:** the build script (`firmware/nano/tools/build.sh`) needs bash and the
  serial tools accept only `/dev/...` ports. The route is WSL2 (Ubuntu 24.04) or a Linux
  container; that is not native Windows support. `host.ts` already resolves the Windows Python
  layout (`Scripts\python.exe`, `py -3.12`) for a future native port.

## Not verified yet

- Desktop installs on Fedora/RHEL and Arch.
- Hub runtime inside WSL2 on Windows: its setup code is unit-tested (`apps/hub/test/runtime/wsl*.test.ts`), but no Windows CI run starts it.
- Firmware builds on Linux arm64, macOS x64 and inside WSL2.
- `esp-emu` execution on Linux (download and hash checked; no CI job runs it yet).
