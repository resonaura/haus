/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { useCallback, useState } from 'react';
import type { HostVideoAudioState } from '../../renderers/host-media.js';

/** Shared mute intent and honest source/device capability, scoped to the selected media. */
export function useCameraAudio({
  sourceKey,
  enabled = true,
}: {
  readonly sourceKey: string;
  readonly enabled?: boolean;
}) {
  const [muted, setMuted] = useState(false);
  const [reported, setReported] = useState<{ key: string; state: HostVideoAudioState }>();
  const state = reported?.key === sourceKey ? reported.state : 'connecting';
  const onAudioState = useCallback(
    (state: HostVideoAudioState) => setReported({ key: sourceKey, state }),
    [sourceKey],
  );
  return {
    muted,
    onAudioState,
    toolbar: {
      muted,
      muteDisabled: !enabled || state === 'missing' || state === 'unavailable',
      muteLabel: !enabled
        ? 'Audio is unavailable in this preview.'
        : state === 'missing'
          ? 'This source has no audio track.'
          : state === 'unavailable'
            ? 'No audio output is available on this device.'
            : muted
              ? 'Unmute camera'
              : 'Mute camera',
      onToggleMute: () => setMuted((previous) => !previous),
    },
  };
}
