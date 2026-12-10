/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

// Runs KazumiGX's PE audits on Haus's legacy executables: `verify.ts <xp|win95> [exe] [flags]`.
// Without an executable it audits the one the matching Haus build stages.

import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { kgxLegacyPaths } from './kgx.js';

const repoRoot = resolve(import.meta.dirname, '../../../../..');
const [audit, ...rest] = process.argv.slice(2);
if (audit !== 'xp' && audit !== 'win95') {
  throw new Error('Usage: verify.ts <xp|win95> [path-to-pe] [audit flags]');
}
const paths = kgxLegacyPaths(repoRoot);
const staged = resolve(
  repoRoot,
  'apps/desktop/out/gpui-legacy',
  audit === 'win95' ? 'haus-desktop-win95.exe' : 'haus-desktop-win2k.exe',
);
const args = rest[0] && !rest[0].startsWith('--') ? rest : [staged, ...rest];
const result = spawnSync(
  'node',
  [audit === 'win95' ? paths.verifyWin95 : paths.verifyXp, ...args],
  {
    stdio: 'inherit',
  },
);
process.exitCode = result.status ?? 1;
