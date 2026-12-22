/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/** Runs Expo for the TV app of this project: `pnpm tv`, `pnpm tv prebuild --clean`. */

import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

const [command = 'start', ...rest] = process.argv.slice(2);
const expo = createRequire(import.meta.url).resolve('expo/bin/cli');
const { status } = spawnSync(process.execPath, [expo, command, ...rest], {
  stdio: 'inherit',
  env: { ...process.env, EXPO_TV: '1' },
});
process.exitCode = status ?? 1;
