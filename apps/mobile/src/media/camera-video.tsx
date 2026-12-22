/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useEffect, useMemo, useRef, useState } from 'react';
import type { CameraModalVideoProps } from '@haus/client/camera';
import { cameraLivePath, cameraRecordingPath } from '@haus/client/session';
import { CameraVideo, cameraStageMediaStyle } from '@haus/ui/components';
import type { ExpoVideoHandle } from '@kgx/renderer-mobile/expo';
import type { MobileCameras } from '../home/cameras';

/** A camera or a recording in the video player of the system. */
export function HubCameraVideo({
  cameras,
  id,
  cameraId,
  recording,
  spec,
  playing,
  muted,
  fill,
  onError,
  onTimeUpdate,
  ...events
}: CameraModalVideoProps & { readonly cameras: MobileCameras }) {
  const player = useRef<ExpoVideoHandle>(null);
  const [live, setLive] = useState(false);
  const failed = useRef(onError);
  failed.current = onError;

  // The playlist of a camera exists only once the hub is streaming it.
  useEffect(() => {
    if (recording) return;
    const view = new AbortController();
    setLive(false);
    cameras.streams.whenLive(cameraId, view.signal).then(
      () => setLive(true),
      () => view.signal.aborted || failed.current(),
    );
    return () => view.abort();
  }, [cameraId, cameras, recording, spec.attempt]);

  const video = useMemo(
    () =>
      recording
        ? cameras.video(cameraRecordingPath(recording.id, spec.original))
        : live
          ? cameras.video(cameraLivePath(cameraId))
          : null,
    [cameraId, cameras, live, recording, spec.original, spec.attempt],
  );

  useEffect(() => {
    if (recording && player.current) player.current.currentTime = spec.startSeconds;
  }, [recording, spec.seekRevision, spec.startSeconds]);

  return (
    <CameraVideo
      {...events}
      mode={recording ? 'recording' : 'live'}
      id={id}
      videoRef={player}
      src={video?.src}
      headers={video?.headers}
      muted={muted}
      autoPlay={recording ? playing : true}
      onTimeUpdate={onTimeUpdate}
      fill={fill}
      ambilight
      style={cameraStageMediaStyle}
      onError={onError}
    />
  );
}
