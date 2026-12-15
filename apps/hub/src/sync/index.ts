/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

export { ConfigJournal, SYNC_TOMBSTONE_RETENTION_MS } from './config.js';
export { ServedWatermark, syncNodeId, type ServedMark } from './origin.js';
export { LiveStateJournal, type LiveStateSource } from './state.js';
export { SyncModule } from './sync.module.js';
export { SyncService, SyncStreamUnavailable } from './sync.service.js';
