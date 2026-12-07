/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useEffect, useState } from 'react';
import { demoCameraFallbackSvgDataUri, type CameraEvent } from '@haus/core/transport';
import {
  CameraMediaStage,
  CameraPlaybackError,
  CameraOfflinePanel,
  type CameraLiveState,
  type CameraReconnectPort,
  CameraVideo,
  CameraStill,
  cameraStageMediaStyle,
} from '@haus/ui/components';
import type { HostVideoEvent, HostVideoProps } from '@haus/ui/renderers';
import { rgba } from '@haus/ui/ir';
import { Text } from '@haus/ui/primitives';
import type {
  CameraModalVideoRenderer,
  CameraPlaybackSpec,
  CameraStreamingContext,
  DemoCameraPreviewResolver,
} from './ports.js';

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
  playbackSpec,
  renderVideo,
  demoPreviewSrc = demoCameraFallbackSvgDataUri,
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
  readonly streaming?: CameraStreamingContext;
  readonly activeSnapshot: string | null;
  readonly liveFrames: NonNullable<HostVideoProps['frameSource']>;
  readonly recordingFrames: NonNullable<HostVideoProps['frameSource']>;
  readonly playbackSpec?: CameraPlaybackSpec;
  readonly renderVideo?: CameraModalVideoRenderer;
  readonly demoPreviewSrc?: DemoCameraPreviewResolver;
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
        {renderVideo ? (
          renderVideo({
            id: recording ? `recording-${selectedRecording?.id}` : `stream-${cameraId}`,
            cameraId,
            hub: streaming.hub,
            recording: selectedRecording,
            spec: playbackSpec ?? { original: false, startSeconds: 0, seekRevision: 0, attempt: 0 },
            playing,
            muted,
            fill,
            onAudioState,
            onLoadedData: () => onStateChange('playing'),
            onPlaying: () => onStateChange('playing'),
            onTimeUpdate: recording ? onTimeUpdate : undefined,
            onEnded: () => (recording ? onRecordingEnded() : onStateChange('stopped')),
            onError: () => onStateChange('stopped'),
          })
        ) : (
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
        )}
      </CameraMediaStage>
    );
  }

  if (demo) {
    return <CameraStill src={demoPreviewSrc(demoScene, 0)} alt={title} fill={fill} />;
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
