/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { usePrewarmCameras as useClientPrewarmCameras } from '@haus/client/camera';
import type { HostCameraStreams } from '@haus/host/camera/streams';
import { warmCanvasFonts } from './fonts.js';

/** Pre-warms Hub leases for available wired cameras and Skia canvas fonts for GPUIX. */
export function usePrewarmCameras(
  streaming: { readonly hub: string; readonly streams: HostCameraStreams } | undefined,
  cameras: readonly { readonly id: string; readonly available?: boolean }[],
  demo?: boolean,
): void {
  useClientPrewarmCameras(streaming, cameras, demo, warmCanvasFonts);
}
