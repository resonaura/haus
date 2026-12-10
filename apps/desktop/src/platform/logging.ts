/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { configurePlatformLogger } from '@kgx/platform-materials';
import { sidebarLog } from '@haus/host/logging/logger';

// KazumiGX's window materials and sidebar log through Haus's Sidebar logger, as Haus's own copies
// did. Imported by the processes that drive them (Electron main, the native desktop host).
configurePlatformLogger({
  info: (message, detail) => sidebarLog.info(message, detail),
  warn: (message, detail) => sidebarLog.warn(message, detail),
});
