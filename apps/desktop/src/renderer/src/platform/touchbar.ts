/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { TouchBarController } from '@haus/touchbar';

export const desktopTouchBar = new TouchBarController(
  () => document.hasFocus() && !document.hidden,
);
let scheduled = false;
desktopTouchBar.subscribe(() => {
  if (scheduled) return;
  scheduled = true;
  queueMicrotask(() => {
    scheduled = false;
    void window.hausNative?.updateTouchBar(desktopTouchBar.getSnapshot()).catch(() => undefined);
  });
});
window.hausNative?.onTouchBarAction(({ id, revision }) => desktopTouchBar.dispatch(id, revision));
