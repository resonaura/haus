/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useEffect, useState } from 'react';
import { recordingDay, type CameraDeviceConfig, type CameraEvent } from '@haus/core/transport';
import {
  CameraMediaStage,
  CameraPlaybackError,
  CameraOfflinePanel,
  type CameraReconnectPort,
  CameraVideo,
  CameraViewMode,
  CameraStill,
  cameraStageMediaStyle,
} from '@haus/ui/components';
import type { HostVideoEvent, HostVideoProps } from '@haus/ui/renderers';
import { rgba } from '@haus/ui/ir';
import { Text } from '@haus/ui/primitives';
import { demoCameraPreviewSrc } from './preview-image.js';
import type { GpuiCameraStreams } from './stream.js';

export type CameraLiveState = 'connecting' | 'playing' | 'reconnecting' | 'stopped';

export interface CameraViewState {
  readonly view: CameraViewMode;
  readonly selectedRecording?: CameraEvent;
  readonly liveState: CameraLiveState;
  readonly playing: boolean;
}

export type CameraViewAction =
  | { readonly type: 'noop' }
  | { readonly type: 'retry' }
  | {
      readonly type: 'transition';
      readonly view: CameraViewMode;
      readonly selectedRecording?: CameraEvent;
      readonly liveState?: CameraLiveState;
      readonly playing?: boolean;
    };

/** Resolve Live/Events tab switches without resetting an already-playing live viewport. */
export function resolveCameraViewSelection(
  current: CameraViewState,
  nextView: CameraViewMode,
): CameraViewAction {
  if (nextView === CameraViewMode.Live) {
    if (current.view === CameraViewMode.Live && !current.selectedRecording) {
      return current.liveState === 'stopped' ? { type: 'retry' } : { type: 'noop' };
    }
    return {
      type: 'transition',
      view: CameraViewMode.Live,
      selectedRecording: undefined,
      liveState: 'connecting',
      playing: true,
    };
  }
  if (current.view === nextView) return { type: 'noop' };
  return {
    type: 'transition',
    view: nextView,
    selectedRecording: current.selectedRecording,
  };
}

export function shiftCameraDay(day: string, delta: number): string {
  const date = new Date(`${day}T12:00:00`);
  date.setDate(date.getDate() + delta);
  return recordingDay(date);
}

export function createDemoCameraConfig(cameraId: string): CameraDeviceConfig {
  return {
    id: cameraId,
    enabled: true,
    motionDetection: { enabled: true, mode: 'objects' },
    homekit: {
      enabled: false,
      processor: 'auto',
      state: 'off',
      recording: false,
      prebufferReady: false,
      talkback: true,
      paired: false,
      pairingManagement: true,
    },
  };
}

export function formatManualRecordingError(err: unknown): string {
  const msg = err instanceof Error ? err.message : 'Recording failed.';
  return msg === 'recording_disabled' ? 'Enable camera recording in Camera settings first.' : msg;
}

export function cameraStatusTag({
  selectedRecording,
  demo,
  available,
  entityState,
  streaming,
  liveState,
}: {
  readonly selectedRecording?: CameraEvent;
  readonly demo?: boolean;
  readonly available: boolean;
  readonly entityState: string;
  readonly streaming: boolean;
  readonly liveState: CameraLiveState;
}): string | undefined {
  if (selectedRecording) return undefined;
  if (demo) return 'DEMO · STILL IMAGE';
  if (!available) return entityState === 'off' ? 'OFF' : 'OFFLINE';
  if (streaming) return liveState === 'playing' ? undefined : liveState.toUpperCase();
  return 'SNAPSHOT';
}

export function CameraModalViewport({
  cameraId,
  reconnectPort,
  title,
  demoScene,
  demo,
  available,
  playing,
  liveState,
  fill,
  selectedRecording,
  streaming,
  activeSnapshot,
  liveFrames,
  recordingFrames,
  onStateChange,
  onTimeUpdate,
  onRecordingEnded,
  onRetry,
  muted,
  onAudioState,
}: {
  readonly cameraId: string;
  readonly reconnectPort?: CameraReconnectPort;
  readonly title: string;
  readonly demoScene?: string;
  readonly demo?: boolean;
  readonly available: boolean;
  readonly playing: boolean;
  readonly liveState: CameraLiveState;
  readonly fill: boolean;
  readonly selectedRecording?: CameraEvent;
  readonly streaming?: { readonly hub: string; readonly streams: GpuiCameraStreams };
  readonly activeSnapshot: string | null;
  readonly liveFrames: NonNullable<HostVideoProps['frameSource']>;
  readonly recordingFrames: NonNullable<HostVideoProps['frameSource']>;
  readonly muted: boolean;
  readonly onAudioState: HostVideoProps['onAudioState'];
  readonly onStateChange: (state: CameraLiveState) => void;
  readonly onTimeUpdate?: (event: HostVideoEvent) => void;
  readonly onRetry: () => void;
  readonly onRecordingEnded: () => void;
}) {
  const [poster, setPoster] = useState<string>();
  const eventId = selectedRecording?.id,
    streams = streaming?.streams,
    hub = streaming?.hub;
  useEffect(() => {
    setPoster(undefined);
    if (!eventId || !streams || !hub || demo) return;
    const abort = new AbortController();
    void streams.thumbnail(hub, eventId, abort.signal).then(
      (image) => {
        if (!abort.signal.aborted) setPoster(image);
      },
      () => {
        if (!abort.signal.aborted) setPoster(undefined);
      },
    );
    return () => abort.abort();
  }, [eventId, streams, hub, demo]);
  if (streaming && !demo && (selectedRecording || available)) {
    const recording = Boolean(selectedRecording);
    return (
      <CameraMediaStage
        foreground={
          liveState === 'stopped' ? (
            recording ? (
              <CameraPlaybackError
                message={
                  recording
                    ? 'This recording could not be played.'
                    : 'The camera stopped sending video.'
                }
                onRetry={onRetry}
              />
            ) : (
              <CameraOfflinePanel
                title={title}
                port={reconnectPort}
                onRetry={onRetry}
                message="The camera stopped sending video."
              />
            )
          ) : undefined
        }
        poster={recording ? poster : activeSnapshot}
        ready={liveState === 'playing'}
        loading={
          (recording ? playing : true) &&
          (liveState === 'connecting' || liveState === 'reconnecting')
        }
        loadingLabel={recording ? 'Preparing your recording…' : undefined}
        retainFrame
        fill={fill}
        ambilight
      >
        <CameraVideo
          mode={recording ? 'recording' : 'live'}
          muted={muted}
          onAudioState={onAudioState}
          id={recording ? `recording-${selectedRecording?.id}` : `stream-${cameraId}`}
          frameSource={recording ? recordingFrames : liveFrames}
          autoPlay={recording ? playing : true}
          onTimeUpdate={recording ? onTimeUpdate : undefined}
          fill={fill}
          ambilight
          style={cameraStageMediaStyle}
          onLoadedData={() => onStateChange('playing')}
          onPlaying={() => onStateChange('playing')}
          onEnded={() => (recording ? onRecordingEnded() : onStateChange('stopped'))}
          onError={() => onStateChange('stopped')}
        />
      </CameraMediaStage>
    );
  }

  if (demo) {
    return <CameraStill src={demoCameraPreviewSrc(demoScene, 0)} alt={title} fill={fill} />;
  }

  if (!available)
    return (
      <CameraMediaStage
        poster={activeSnapshot}
        ready={false}
        loading={false}
        fill={fill}
        ambilight
        foreground={<CameraOfflinePanel title={title} port={reconnectPort} onRetry={onRetry} />}
      />
    );

  if (activeSnapshot) {
    return <CameraStill src={activeSnapshot} alt={title} fill={fill} transitionMs={220} />;
  }

  return (
    <Text size={12} style={{ typography: { color: rgba(255, 255, 255, 0.56) } }}>
      {available ? 'Connecting to camera…' : 'Camera unavailable'}
    </Text>
  );
}
