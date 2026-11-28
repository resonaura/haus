/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useCallback, useRef, useState } from 'react';
import { canPlayOriginalImmediately, recordingSeek, type CameraEvent } from '@haus/core/transport';
import type { HostVideoEvent } from '@haus/ui/renderers';
import type { GpuiCameraStreams } from './stream.js';
import type { CameraLiveState } from './modal-stage.js';

export function useNativeCameraPlayback(
  cameraId: string,
  recording: CameraEvent | undefined,
  streaming: { readonly hub: string; readonly streams: GpuiCameraStreams } | undefined,
) {
  const [attempt, setAttempt] = useState(0);
  const [liveState, setLiveState] = useState<CameraLiveState>('connecting');
  const [playing, updatePlaying] = useState(true);
  const [seconds, setSeconds] = useState(0);
  const position = useRef({ id: '', seconds: 0 });
  const [seek, setSeek] = useState({ id: '', seconds: 0, revision: 0 });
  const id = recording?.id;
  const start = seek.id === id ? seek.seconds : 0;
  const hub = streaming?.hub,
    streams = streaming?.streams;
  const original = recording ? canPlayOriginalImmediately(recording) : false;
  const status = useCallback((state: 'playing' | 'reconnecting') => {
    // The surface, rather than decoder acquisition, confirms a presented first frame.
    if (state === 'reconnecting') setLiveState(state);
  }, []);
  const liveFrames = useCallback(
    (signal: AbortSignal) => {
      if (!streams || !hub) throw new Error('Streaming unavailable.');
      return streams.open(hub, cameraId, signal, status);
    },
    [streams, hub, cameraId, status, attempt],
  );
  const recordingFrames = useCallback(
    (signal: AbortSignal) => {
      if (!streams || !hub || !id) throw new Error('Recording unavailable.');
      return streams.openRecording(hub, id, signal, { original, startSeconds: start });
    },
    [streams, hub, id, original, start, seek.revision, attempt],
  );
  const seekTo = (time: number, target = recording) => {
    if (!target) return;
    const id = target.id;
    const next = recordingSeek(time, target.duration);
    position.current = { id, seconds: next };
    setSeconds(next);
    setSeek((previous) => ({ id, seconds: next, revision: previous.revision + 1 }));
    setLiveState('connecting');
  };
  const setPlaying = (next: boolean | ((previous: boolean) => boolean)) => {
    const value = typeof next === 'function' ? next(playing) : next;
    if (value && !playing && position.current.id === id) seekTo(position.current.seconds);
    updatePlaying(value);
  };
  const onTimeUpdate = (event: HostVideoEvent) => {
    if (!id || !Number.isFinite(event.currentTime)) return;
    position.current = { id, seconds: event.currentTime };
    setSeconds((previous) =>
      Math.floor(previous) === Math.floor(event.currentTime) ? previous : event.currentTime,
    );
  };
  const readPlaybackClock = () => ({
    seconds: position.current.id === id ? position.current.seconds : 0,
    duration: recording?.duration ?? 0,
    playing,
    ready: liveState === 'playing',
  });
  return {
    readPlaybackClock,
    retry: () => {
      setLiveState('connecting');
      if (recording) seekTo(position.current.seconds);
      else setAttempt((value) => value + 1);
    },
    liveState,
    setLiveState,
    playing,
    setPlaying,
    seconds: position.current.id === id ? seconds : 0,
    liveFrames,
    recordingFrames,
    seekTo,
    onTimeUpdate,
  };
}
