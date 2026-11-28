/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useMemo } from 'react';
import { CameraTalkControl } from '@haus/ui/components';
import { openBrowserTalk } from '@haus/ui/web';
import type { CameraTalkPort } from '@haus/ui/controls';
import { useCameraSettings } from '../../hooks/useCameraSettings';

export function CameraTalk({
  cameraId,
  demo,
  providerHint,
}: {
  cameraId: string;
  demo: boolean;
  providerHint?: 'eufy';
}) {
  const camera = useCameraSettings(cameraId, !demo);
  const port = useMemo<CameraTalkPort | undefined>(() => {
    const api = window.hausNative;
    if (!api || demo) return undefined;
    return {
      open: (signal) =>
        openBrowserTalk(
          {
            start: () => api.startTalk(cameraId),
            write: (bytes) => api.writeTalk(bytes),
            stop: () => api.stopTalk(),
          },
          signal,
        ),
    };
  }, [cameraId, demo]);
  if (demo || (!camera?.talkAvailable && !providerHint)) return null;
  return (
    <CameraTalkControl
      port={port}
      available={camera?.talkAvailable === true}
      unavailableReason={
        providerHint === 'eufy'
          ? 'Eufy Talk is unavailable. Check the camera connection and recording service.'
          : undefined
      }
    />
  );
}
