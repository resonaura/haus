/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { join } from 'node:path';
import { requireGpuiBun } from '../../src/gpui/bun.ts';
import { prepareMacDevAppBundle } from '../dev/bundle.ts';
import { runDesktopDev } from '../dev/launcher.ts';

requireGpuiBun();

await runDesktopDev({
  label: 'gpui',
  async prepare({ desktopRoot, env }) {
    const { stageAudioOutput } = await import('@haus/media/build');
    await stageAudioOutput();

    const bunBinary = join(
      process.env.HOME ?? '',
      '.bun/bin',
      process.platform === 'win32' ? 'bun.exe' : 'bun',
    );
    const rawBunExecutable = process.versions.bun ? process.execPath : bunBinary;
    const executable =
      process.platform === 'darwin'
        ? (
            await prepareMacDevAppBundle({
              desktopRoot,
              target: { kind: 'gpui', sourceBinaryPath: rawBunExecutable },
            })
          ).executablePath
        : rawBunExecutable;

    return {
      command: executable,
      args: ['--hot', '--conditions=development', 'src/gpui/index.tsx', ...process.argv.slice(2)],
      env: {
        ...env,
        NODE_ENV: env.NODE_ENV ?? 'production',
      },
    };
  },
});
