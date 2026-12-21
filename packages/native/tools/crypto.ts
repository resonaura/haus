/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/**
 * Compiler and linker flags for the host's vetted cryptography libraries, which the platform
 * adapters call: OpenSSL's libcrypto (`platform/openssl`), and mbedTLS's libmbedcrypto and
 * libsodium (`platform/mbedtls` and `platform/sodium`, the ESP-IDF adapters, checked on hosts
 * against OpenSSL). pkg-config finds
 * them where it knows them; otherwise the system paths are assumed. Include directories become
 * `-isystem`, so the core's `-pedantic -Werror` does not judge the libraries' headers.
 */

import { spawnSync } from 'node:child_process';

export interface Library {
  readonly cflags: readonly string[];
  readonly libs: readonly string[];
}

function pkgConfig(module: string, option: '--cflags' | '--libs'): string[] | undefined {
  const result = spawnSync('pkg-config', [option, module], { encoding: 'utf8' });
  if (result.status !== 0) return undefined;
  return result.stdout
    .trim()
    .split(/\s+/)
    .filter((flag) => flag.length > 0);
}

function library(module: string, fallback: string): Library {
  const cflags = pkgConfig(module, '--cflags');
  const libs = pkgConfig(module, '--libs');
  if (cflags === undefined || libs === undefined) return { cflags: [], libs: [fallback] };
  return {
    cflags: cflags.flatMap((flag) =>
      flag.startsWith('-I') ? ['-isystem', flag.slice(2)] : [flag],
    ),
    libs,
  };
}

export const libcrypto = (): Library => library('libcrypto', '-lcrypto');
export const libssl = (): Library => library('libssl', '-lssl');
export const mbedcrypto = (): Library => library('mbedcrypto', '-lmbedcrypto');
export const sodium = (): Library => library('libsodium', '-lsodium');
