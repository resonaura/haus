/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { app, type BrowserWindow } from 'electron';
import { parseTouchBarModel, type TouchBarSnapshot } from '@haus/touchbar';
import { NATIVE_CHANNELS } from '../../shared/native.js';
import { openTouchBar } from '@haus/touchbar/desktop';

export function installTouchBar(
  window: () => BrowserWindow | null,
  handle: (channel: string, callback: (...args: unknown[]) => unknown) => void,
) {
  const active = () => {
    const owner = window();
    return Boolean(
      owner &&
      !owner.isDestroyed() &&
      owner.isFocused() &&
      owner.isVisible() &&
      !owner.isMinimized(),
    );
  };
  let current: TouchBarSnapshot = { revision: 0, title: 'Haus', items: [] };
  const bar = openTouchBar((id, revision) => {
    if (active() && current.revision === revision)
      window()?.webContents.send(NATIVE_CHANNELS.touchBarAction, { id, revision });
  }, active);
  handle(NATIVE_CHANNELS.touchBarUpdate, (input) => {
    if (!input || typeof input !== 'object') throw new Error('Invalid Touch Bar update.');
    const revision = 'revision' in input ? input.revision : undefined;
    if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0)
      throw new Error('Invalid Touch Bar revision.');
    current = { ...parseTouchBarModel(input), revision };
    bar.update(current);
  });
  app.once('before-quit', () => bar.close());
  return {
    focus: () => bar.update(current),
    detach: () => {
      current = { title: 'Haus', items: [], revision: current.revision + 1 };
      bar.detach();
    },
  };
}
