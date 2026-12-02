/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { join } from 'node:path';
import { prepareMacDevAppBundle } from './dev/bundle.ts';
import { runDesktopDev } from './dev/launcher.ts';

await runDesktopDev({
  label: 'electron',
  async prepare({ desktopRoot, env }) {
    if (process.platform === 'darwin') {
      const bundle = await prepareMacDevAppBundle({
        desktopRoot,
        target: { kind: 'electron' },
      });
      env.ELECTRON_EXEC_PATH = bundle.executablePath;
      // Electron uses the workspace's package.json and freshly-built out/main entry.
      env.ELECTRON_ENTRY = desktopRoot;
    }
    const bin = join(
      desktopRoot,
      'node_modules/.bin',
      process.platform === 'win32' ? 'electron-vite.cmd' : 'electron-vite',
    );
    return {
      command: bin,
      args: ['dev', '--watch'],
      env,
    };
  },
});
