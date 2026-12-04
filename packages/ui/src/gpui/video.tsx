/* @jsxImportSource @gpuix/react */
/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ImgInstance, StyleDesc } from '@gpuix/react';
import type { HostVideoFrame, HostVideoProps } from '../renderers/host.js';
import { MediaComposition } from '../primitives/composition.js';
import { playbackVolume, type MediaSize } from '../controls/camera/presentation.js';
import { useHausUi } from '../primitives/context.js';
import { GpuiFrameHandoff, type NativeFrameHandoff } from './handoff.js';

const transparentPixel = new Uint8Array(4);
let nextHandoff = 0;
const AMBILIGHT_WIDTH = 64;
const AMBILIGHT_HEIGHT = 36;
const AMBILIGHT_INTERVAL_MS = 125;

function sampleAmbilightFrame(
  src: Uint8Array,
  srcWidth: number,
  srcHeight: number,
  dst: Uint8Array,
): boolean {
  if (srcWidth <= 0 || srcHeight <= 0 || src.byteLength < srcWidth * srcHeight * 4) return false;
  for (let y = 0; y < AMBILIGHT_HEIGHT; y++) {
    const y0 = Math.min(srcHeight - 1, Math.floor(((y + 0.25) * srcHeight) / AMBILIGHT_HEIGHT));
    const y1 = Math.min(srcHeight - 1, Math.floor(((y + 0.75) * srcHeight) / AMBILIGHT_HEIGHT));
    const row0 = y0 * srcWidth * 4;
    const row1 = y1 * srcWidth * 4;
    const dstRow = y * AMBILIGHT_WIDTH * 4;
    for (let x = 0; x < AMBILIGHT_WIDTH; x++) {
      const x0 = Math.min(srcWidth - 1, Math.floor(((x + 0.25) * srcWidth) / AMBILIGHT_WIDTH)) * 4;
      const x1 = Math.min(srcWidth - 1, Math.floor(((x + 0.75) * srcWidth) / AMBILIGHT_WIDTH)) * 4;
      const p00 = row0 + x0;
      const p01 = row0 + x1;
      const p10 = row1 + x0;
      const p11 = row1 + x1;
      const out = dstRow + x * 4;
      dst[out] = (src[p00]! + src[p01]! + src[p10]! + src[p11]! + 2) >> 2;
      dst[out + 1] = (src[p00 + 1]! + src[p01 + 1]! + src[p10 + 1]! + src[p11 + 1]! + 2) >> 2;
      dst[out + 2] = (src[p00 + 2]! + src[p01 + 2]! + src[p10 + 2]! + src[p11 + 2]! + 2) >> 2;
      dst[out + 3] = 255;
    }
  }
  return true;
}

export function GpuiVideo({ video, style }: { video: HostVideoProps; style: StyleDesc }) {
  const { viewport } = useHausUi();
  const [size, setSize] = useState<MediaSize>();
  const intrinsic = useRef<MediaSize | undefined>(undefined);
  const sampleInterval = useRef(AMBILIGHT_INTERVAL_MS);
  const lastFrame = useRef<HostVideoFrame | undefined>(undefined);
  const [handoff, setHandoff] = useState<NativeFrameHandoff>();
  const image = useRef<ImgInstance>(null);
  const ambientImage = useRef<ImgInstance>(null);
  const ambientState = useRef<{
    pixels: Uint8Array;
    format: 'bgra' | 'rgba';
    valid: boolean;
    sampledAt: number;
  }>({
    pixels: new Uint8Array(AMBILIGHT_WIDTH * AMBILIGHT_HEIGHT * 4),
    format: 'rgba',
    valid: false,
    sampledAt: 0,
  });
  const callbacks = useRef(video);
  const presented = useRef(false);
  const previousSource = useRef(video.frameSource);
  const { frameSource, id, poster, ambilight } = video;
  useLayoutEffect(() => {
    callbacks.current = video;
    sampleInterval.current = viewport.reducedMotion ? 1000 : AMBILIGHT_INTERVAL_MS;
  });

  useEffect(() => {
    if (!handoff?.fading) return;
    const timer = setTimeout(
      () => setHandoff(undefined),
      viewport.reducedMotion ? 0 : (video.composition?.handoffDurationMs ?? 220),
    );
    return () => clearTimeout(timer);
  }, [
    handoff?.frame,
    handoff?.fading,
    viewport.reducedMotion,
    video.composition?.handoffDurationMs,
  ]);

  useLayoutEffect(() => {
    if (!ambilight || !frameSource) return;
    const target = ambientImage.current;
    const state = ambientState.current;
    if (!target) return;
    if (state.valid) {
      target.setImagePixels(AMBILIGHT_WIDTH, AMBILIGHT_HEIGHT, state.pixels, {
        format: state.format,
      });
    } else {
      target.setImagePixels(1, 1, transparentPixel);
    }
  }, [ambilight, frameSource]);

  useLayoutEffect(() => {
    const target = image.current;
    if (!target) return;
    const sourceChanged = previousSource.current !== frameSource;
    previousSource.current = frameSource;
    if (sourceChanged) {
      const frame = lastFrame.current,
        ambient = ambientState.current;
      if (frame && callbacks.current.composition)
        setHandoff({
          generation: ++nextHandoff,
          frame: { ...frame, pixels: new Uint8Array(frame.pixels) },
          ambient: ambient.pixels.slice(),
          ambientFormat: ambient.format,
          ambientWidth: AMBILIGHT_WIDTH,
          ambientHeight: AMBILIGHT_HEIGHT,
          fading: false,
        });
      ambient.sampledAt = 0;
    }
    const playing = video.autoPlay !== false;
    if (!playing && !sourceChanged && presented.current) {
      callbacks.current.onPause?.();
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    void (async () => {
      let receivedFrame = false;
      try {
        if (!frameSource) throw new Error('No native video source.');
        if (!presented.current) {
          target.setImagePixels(1, 1, transparentPixel);
          ambientImage.current?.setImagePixels(1, 1, transparentPixel);
        }
        for await (const frame of frameSource(signal, {
          audio: playing
            ? {
                controls: () => ({
                  muted: callbacks.current.muted ?? false,
                  volume: playbackVolume(callbacks.current.volume),
                }),
                onState: (state) => {
                  if (!signal.aborted) callbacks.current.onAudioState?.(state);
                },
              }
            : undefined,
        })) {
          if (signal.aborted) return;
          if (
            intrinsic.current?.width !== frame.width ||
            intrinsic.current.height !== frame.height
          ) {
            intrinsic.current = { width: frame.width, height: frame.height };
            setSize(intrinsic.current);
          }
          target.setImagePixels(frame.width, frame.height, frame.pixels, { format: frame.format });
          callbacks.current.onVisualSample?.(frame);
          lastFrame.current = frame;
          presented.current = true;
          const now = performance.now();
          const state = ambientState.current;
          if (!state.valid || now - state.sampledAt >= sampleInterval.current) {
            if (sampleAmbilightFrame(frame.pixels, frame.width, frame.height, state.pixels)) {
              state.format = frame.format;
              state.valid = true;
              state.sampledAt = now;
              if (callbacks.current.ambilight) {
                ambientImage.current?.setImagePixels(
                  AMBILIGHT_WIDTH,
                  AMBILIGHT_HEIGHT,
                  state.pixels,
                  { format: state.format },
                );
              }
            }
          }
          if (frame.time !== undefined)
            callbacks.current.onTimeUpdate?.({ currentTime: frame.time, duration: NaN, target });
          if (!receivedFrame) {
            receivedFrame = true;
            setHandoff((previous) => (previous ? { ...previous, fading: true } : previous));
            callbacks.current.onLoadedData?.({
              currentTime: frame.time ?? 0,
              duration: NaN,
              width: frame.width,
              height: frame.height,
              target,
            });
            if (!playing) {
              callbacks.current.onPause?.();
              return;
            }
            callbacks.current.onPlaying?.();
          }
        }
        if (!receivedFrame) throw new Error('No frames received.');
        if (!signal.aborted) callbacks.current.onEnded?.();
      } catch {
        if (!signal.aborted) callbacks.current.onError?.({ currentTime: 0, duration: NaN, target });
      }
    })();
    return () => {
      controller.abort();
    };
  }, [frameSource, video.autoPlay]);

  const composition = video.composition ?? (ambilight ? {} : undefined);
  if (composition)
    return (
      <div style={{ position: 'relative', width: '100%', height: '100%' }}>
        <MediaComposition
          id={id}
          size={size}
          onPictureBounds={video.onPictureBounds}
          objectFit={video.objectFit}
          ambilight={ambilight}
          options={composition}
          style={video.style}
          picture={(fit) => (
            <img
              key="video"
              ref={image}
              testId={id}
              src={frameSource ? undefined : poster}
              style={{ width: '100%', height: '100%' }}
              objectFit={fit}
            />
          )}
          ambient={
            <img
              key="ambilight"
              ref={ambientImage}
              src={frameSource ? undefined : poster}
              style={{ width: '100%', height: '100%' }}
              objectFit="cover"
            />
          }
        />
        {handoff && (
          <GpuiFrameHandoff
            // A new snapshot replaces an in-flight fade and its native image surfaces.
            key={handoff.generation}
            handoff={handoff}
            fill={video.objectFit ?? 'contain'}
            ambilight={ambilight}
            durationMs={viewport.reducedMotion ? 0 : (composition.handoffDurationMs ?? 220)}
          />
        )}
      </div>
    );

  return (
    <img
      ref={image}
      testId={id}
      src={frameSource ? undefined : poster}
      style={style}
      objectFit={video.objectFit ?? 'contain'}
    />
  );
}
