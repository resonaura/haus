/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { collectGarbageWhenIdle } from '@kgx/react';
import { requireGpuiBun } from './bun.js';

declare global {
  var hausGpuiStopIdleGc: (() => void) | undefined;
}

requireGpuiBun();
globalThis.hausGpuiStopIdleGc?.();
globalThis.hausGpuiStopIdleGc = collectGarbageWhenIdle();
if (process.argv.includes('--check-native')) {
  const { __napiBindingTarget, KazumiGXRenderer } = await import('@kgx/native');
  if (__napiBindingTarget !== 'native') throw new Error('Expected a native GPUIX addon.');
  new KazumiGXRenderer();
  console.log(`Haus GPUIX native ${process.platform}/${process.arch}`);
  process.exit(0);
}

await import('./index.js');
