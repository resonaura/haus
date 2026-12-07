/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { NativeDriverPcmDiagnostics } from '@haus/core/media';
import type { ManagementPort } from '@haus/core/transport';
import type { HausAction } from '@haus/ha/types';

/** The native host owns PCM and credentials; UI code only starts/stops a route. */
export interface DesktopMediaManagementPort extends ManagementPort {
  startSystemAudio(
    routeId: string,
    onError: (error: unknown) => void,
    onDiagnostics?: (diagnostics: NativeDriverPcmDiagnostics) => void,
  ): () => void;
  callService?(action: HausAction): Promise<unknown>;
}

export function hasNativeSystemAudio(port: ManagementPort): port is DesktopMediaManagementPort {
  return 'startSystemAudio' in port && typeof port.startSystemAudio === 'function';
}
