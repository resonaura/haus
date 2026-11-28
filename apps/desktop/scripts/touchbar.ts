/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { runTouchBar } from '@haus/touchbar/linux';

if (process.argv.includes('--renderer')) {
  const directory = process.argv[process.argv.indexOf('--renderer') + 1];
  if (!directory) throw new Error('Usage: touchbar --renderer /path/to/built/react-drm');
  runTouchBar(directory);
}
