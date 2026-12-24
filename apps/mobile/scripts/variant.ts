/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/** Runs Expo for another app of this project: `pnpm tv`, `pnpm quest prebuild --clean`. */

import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

const [variant, command = 'start', ...rest] = process.argv.slice(2);
if (variant !== 'EXPO_TV' && variant !== 'EXPO_QUEST')
  throw new Error('Say EXPO_TV or EXPO_QUEST.');
const expo = createRequire(import.meta.url).resolve('expo/bin/cli');
const { status } = spawnSync(process.execPath, [expo, command, ...rest], {
  stdio: 'inherit',
  env: { ...process.env, [variant]: '1' },
});
process.exitCode = status ?? 1;
