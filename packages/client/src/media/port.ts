/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { HostMediaManagementPort } from '@haus/core/media';
import type { ManagementPort } from '@haus/core/transport';

/** The native host owns PCM and credentials; UI code only starts/stops a route. */
export type DesktopMediaManagementPort = HostMediaManagementPort;

export function hasNativeSystemAudio(port: ManagementPort): port is DesktopMediaManagementPort {
  return 'startSystemAudio' in port && typeof port.startSystemAudio === 'function';
}
