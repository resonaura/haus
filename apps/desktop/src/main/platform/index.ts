/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { app, type BrowserWindow, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron';
import { installDesktopFeedback } from './feedback.js';
import { installTouchBar } from './touchbar.js';
import { watchMainWindow } from './windows.js';

export function installDesktopPlatform(
  window: () => BrowserWindow | null,
  assertSender: (event: IpcMainEvent | IpcMainInvokeEvent) => void,
  handle: (channel: string, callback: (...args: unknown[]) => unknown) => void,
) {
  const feedback = installDesktopFeedback(window, assertSender, handle);
  const bar = installTouchBar(window, handle);
  watchMainWindow(app, window, {
    focus() {
      feedback.focus();
      bar.focus();
    },
    blur() {
      feedback.blur();
    },
    closed() {
      feedback.blur();
      bar.detach();
    },
  });
}
