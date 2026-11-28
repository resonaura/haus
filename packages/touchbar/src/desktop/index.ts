/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import type { TouchBarSnapshot } from '../index.js';
import { macTouchBar } from './macos.js';
import { linuxTouchBar } from './linux.js';

export function openTouchBar(
  action: (id: string, revision: number) => void,
  active: () => boolean,
) {
  let backend: { update(model: TouchBarSnapshot): void; detach(): void; close(): void } | undefined;
  let status: 'available' | 'unsupported' | 'failed' = 'unsupported';
  try {
    backend =
      process.platform === 'darwin'
        ? macTouchBar(action, active)
        : process.platform === 'linux'
          ? linuxTouchBar(action, active)
          : undefined;
    if (backend) status = 'available';
  } catch (error) {
    status = 'failed';
    console.warn(
      'Touch Bar unavailable:',
      error instanceof Error ? error.message : 'Native initialization failed.',
    );
  }
  return {
    status,
    update: (model: TouchBarSnapshot) => backend?.update(model),
    detach: () => backend?.detach(),
    close: () => backend?.close(),
  };
}

export { macTouchBar } from './macos.js';
