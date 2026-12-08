/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

/** Browser no-op stub for `bonjour-service`; Hub performs LAN mDNS discovery server-side. */
export class Bonjour {
  find() {
    return { start() {}, stop() {} };
  }
  destroy() {}
}
