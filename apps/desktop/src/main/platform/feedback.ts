/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import {
  app,
  ipcMain,
  type BrowserWindow,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
} from 'electron';
import { openDesktopHaptics } from '@haus/haptics/desktop';
import { NATIVE_CHANNELS } from '../../shared/native.js';
import { parseHapticPreferences } from '@haus/haptics';

export function installDesktopFeedback(
  window: () => BrowserWindow | null,
  assertSender: (event: IpcMainEvent | IpcMainInvokeEvent) => void,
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
  const service = openDesktopHaptics(app.getPath('userData'), active);
  // Report initialization errors through the settings request, never an unhandled rejection.
  void service.catch(() => undefined);
  app.once('before-quit', () => void service.then((port) => port.close()).catch(() => undefined));
  handle(NATIVE_CHANNELS.hapticSettings, async (checkDevice) => {
    const port = await service;
    if (checkDevice === true) port.probe();
    return port.getSnapshot();
  });
  handle(NATIVE_CHANNELS.hapticConfigure, async (input) => {
    const next = parseHapticPreferences(input),
      port = await service;
    await port.update(next);
    if (next.enabled) port.probe();
    return port.getSnapshot();
  });
  const feedback = (event: IpcMainEvent, kind: unknown) => {
    try {
      assertSender(event);
      if (
        !active() ||
        (kind !== 'detent' &&
          kind !== 'power-on' &&
          kind !== 'power-off' &&
          kind !== 'lock' &&
          kind !== 'unlock')
      )
        return;
      void service
        .then((port) => port.perform(kind, kind === 'detent' ? undefined : 'pointer'))
        .catch(() => undefined);
    } catch {
      /* Dismissed or untrusted renderers cannot actuate a trackpad. */
    }
  };
  ipcMain.on(NATIVE_CHANNELS.controlFeedback, feedback);
  ipcMain.on(NATIVE_CHANNELS.hapticFeedback, (event, pattern: unknown) => {
    if (['generic', 'alignment', 'levelChange'].includes(String(pattern)))
      feedback(event, 'detent');
  });
  return {
    focus: () => void service.then((port) => port.probe()).catch(() => undefined),
    blur: () => void service.then((port) => port.cancel()).catch(() => undefined),
  };
}
