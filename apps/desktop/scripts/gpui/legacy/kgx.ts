/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * The legacy Windows host is KazumiGX source (`crates/engine/packages/host-legacy`), not an npm
 * package, so these builds need a KazumiGX checkout: `KGX_ROOT`, or `kgx` beside this repository.
 */
export function kgxRoot(repoRoot: string): string {
  const root = resolve(repoRoot, process.env.KGX_ROOT ?? '../kgx');
  if (!existsSync(resolve(root, 'crates/engine/packages/host-legacy/Cargo.toml'))) {
    throw new Error(
      `No KazumiGX checkout at ${root}. Clone resonaura/kgx there or set KGX_ROOT to one.`,
    );
  }
  return root;
}

/** Paths inside the KazumiGX checkout that the legacy builds read. */
export function kgxLegacyPaths(repoRoot: string) {
  const root = kgxRoot(repoRoot);
  return {
    root,
    hostLegacy: resolve(root, 'crates/engine/packages/host-legacy'),
    verifyWin95: resolve(root, 'packages/hosts/legacy/verify/verify-pe-win95.mjs'),
    verifyXp: resolve(root, 'packages/hosts/legacy/verify/verify-pe-xp.mjs'),
    engineLicense: resolve(root, 'crates/engine/LICENSE'),
    runtimeApacheLicense: resolve(root, 'crates/engine/runtime/LICENSE-APACHE'),
    runtimeGplLicense: resolve(root, 'crates/engine/runtime/LICENSE-GPL'),
  };
}

/** The Rust toolchain the engine is pinned to. */
export function kgxRustToolchain(repoRoot: string): string {
  const upstream: unknown = JSON.parse(
    readFileSync(resolve(kgxRoot(repoRoot), 'UPSTREAM.json'), 'utf8'),
  );
  const channel =
    typeof upstream === 'object' && upstream !== null && 'rustToolchain' in upstream
      ? upstream.rustToolchain
      : undefined;
  if (typeof channel !== 'string') throw new Error('UPSTREAM.json has no rustToolchain');
  return channel;
}
