/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** The C++ worker of `@kgx/icons` as Haus builds and ships it, or null: TypeScript draws then. */
export function findHausIconWorker(): string | null {
  const here = dirname(fileURLToPath(import.meta.url));
  const places = [
    process.env.HAUS_ICON_WORKER_BIN,
    '/usr/local/bin/haus-icon-worker',
    resolve(here, '../haus-icon-worker'),
    resolve(here, '../../dist/haus-icon-worker'),
    resolve('packages/icons/dist/haus-icon-worker'),
  ];
  return places.find((place) => place && existsSync(place)) ?? null;
}
