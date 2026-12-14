/*
 * Haus — A thoughtful home
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

export const EVENTS_SERVICE = Symbol('EVENTS_SERVICE');

export const RECORDING_CAMERAS = Symbol('RECORDING_CAMERAS');

// Ports consumed by the camera domain are owned there (Phase 78 §9).
export { RECORDING_BACKUPS, RECORDING_CONFIG, RECORDING_SESSIONS } from '../camera/ports.js';
export { RECORDING_CLUSTER } from '../cluster/ports.js';
