/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { useEffect, useRef } from 'react';
import Hls from 'hls.js';
import type { CameraModalVideoProps } from '@haus/client/camera';
import { CameraVideo, cameraStageMediaStyle } from '@haus/ui/components';

/**
 * Browser `<video>` + `hls.js` camera player served exclusively over same-origin Hub routes
 * authenticated via HttpOnly SameSite=Strict session cookies (zero tokens in URLs).
 */
export function WebCameraVideo({
  id,
  cameraId,
  recording,
  spec,
  playing,
  muted,
  fill,
  onAudioState,
  onLoadedData,
  onPlaying,
  onTimeUpdate,
  onEnded,
  onError,
}: CameraModalVideoProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const callbacksRef = useRef({ onAudioState, onError });
  callbacksRef.current = { onAudioState, onError };

  const recordingSrc = recording
    ? `/api/events/${encodeURIComponent(recording.id)}/video${spec.original ? '?format=1&original=1' : ''}`
    : undefined;
  const liveSrc = `/api/cameras/${encodeURIComponent(cameraId)}/live/index.m3u8`;

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;

    if (recordingSrc) {
      video.src = recordingSrc;
      const applyStart = () => {
        if (spec.startSeconds > 0 && Number.isFinite(video.duration)) {
          video.currentTime = Math.min(spec.startSeconds, Math.max(0, video.duration - 0.1));
        }
        if (playing) void video.play().catch(() => undefined);
      };
      video.addEventListener('loadedmetadata', applyStart, { once: true });
      video.load();
      return () => {
        video.removeEventListener('loadedmetadata', applyStart);
        video.pause();
        video.removeAttribute('src');
        video.load();
      };
    }

    if (Hls.isSupported()) {
      const hls = new Hls({
        lowLatencyMode: true,
        backBufferLength: 15,
        liveSyncDurationCount: 2,
        xhrSetup: (xhr) => {
          xhr.withCredentials = true;
          xhr.setRequestHeader('X-Haus-Client', '1');
        },
      });
      hls.attachMedia(video);
      hls.on(Hls.Events.MEDIA_ATTACHED, () => {
        hls.loadSource(liveSrc);
      });
      hls.on(Hls.Events.MANIFEST_PARSED, (_event, data) => {
        const hasAudio = data.levels.some((lvl) => Boolean(lvl.audioCodec));
        callbacksRef.current.onAudioState?.(hasAudio ? 'available' : 'missing');
        void video.play().catch(() => undefined);
      });
      hls.on(Hls.Events.ERROR, (_event, data) => {
        if (!data.fatal) return;
        if (data.type === Hls.ErrorTypes.NETWORK_ERROR) hls.startLoad();
        else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) hls.recoverMediaError();
        else callbacksRef.current.onError();
      });
      return () => {
        hls.destroy();
        video.pause();
        video.removeAttribute('src');
      };
    }

    video.src = liveSrc;
    void video.play().catch(() => undefined);
    return () => {
      video.pause();
      video.removeAttribute('src');
    };
  }, [liveSrc, recordingSrc, spec.attempt]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !recordingSrc) return;
    if (spec.startSeconds >= 0 && Math.abs(video.currentTime - spec.startSeconds) > 0.35) {
      if (video.readyState >= 1) video.currentTime = spec.startSeconds;
    }
  }, [recordingSrc, spec.seekRevision, spec.startSeconds]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !recordingSrc) return;
    if (playing) void video.play().catch(() => undefined);
    else video.pause();
  }, [playing, recordingSrc]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    video.muted = muted;
  }, [muted]);

  return (
    <CameraVideo
      mode={recording ? 'recording' : 'live'}
      id={id}
      videoRef={(node) => {
        videoRef.current = node instanceof HTMLVideoElement ? node : null;
      }}
      src={recordingSrc}
      muted={muted}
      autoPlay={recording ? playing : true}
      onAudioState={onAudioState}
      onTimeUpdate={recording ? onTimeUpdate : undefined}
      fill={fill}
      ambilight
      style={cameraStageMediaStyle}
      onLoadedData={onLoadedData}
      onPlaying={onPlaying}
      onEnded={onEnded}
      onError={onError}
    />
  );
}
