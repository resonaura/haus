/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
// Sets Haus's Touch Bar identity before anything else reads it.
import '../src/platform/touchbar.js';
import { runTouchBar } from '@kgx/touchbar/linux';

if (process.argv.includes('--renderer')) {
  const directory = process.argv[process.argv.indexOf('--renderer') + 1];
  if (!directory) throw new Error('Usage: touchbar --renderer /path/to/built/react-drm');
  runTouchBar(directory);
}
