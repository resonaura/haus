/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import * as React from 'react';
import type { RenderContext } from './contract.js';
import type { HostVideoEvent, HostVideoProps } from './host-media.js';
import { collectDataAttrs, mergeSurfaceStyle } from './dom-helpers.js';
import { compileStyleToReactCss } from './react-dom.js';
import { assignRef } from './scroll-handle.js';
import { MediaComposition } from '../primitives/composition.js';
import { playbackVolume, type MediaSize } from '../controls/camera/presentation.js';
import { observeAmbientVideo } from '../web/ambient.js';
import { createDomPixelSampler } from './media/sample.js';

function wrapVideoEvent(event: React.SyntheticEvent<HTMLVideoElement>): HostVideoEvent {
  const el = event.currentTarget;
  return {
    currentTime: el.currentTime,
    duration: el.duration,
    width: el.videoWidth,
    height: el.videoHeight,
    errorCode: el.error?.code,
    target: el,
  };
}

export function DomVideo({
  props,
  context,
}: {
  readonly props: HostVideoProps;
  readonly context: RenderContext;
}): React.ReactElement {
  const element = React.useRef<HTMLVideoElement | null>(null);
  const ambient = React.useRef<HTMLCanvasElement | null>(null);
  const [size, setSize] = React.useState<MediaSize>();
  const attach = React.useCallback(
    (node: HTMLVideoElement | null) => {
      element.current = node;
      assignRef(props.videoRef, node);
    },
    [props.videoRef],
  );
  const composed = Boolean(props.composition || props.ambilight);
  React.useEffect(() => {
    const video = element.current;
    const callback = props.onVisualSample;
    if (!video || !callback) return;
    const sample = createDomPixelSampler();
    const tick = () => {
      if (video.readyState < 2) return;
      const frame = sample(video);
      callback(frame);
      if (!frame) clearInterval(timer);
    };
    const timer = setInterval(tick, 250);
    tick();
    return () => clearInterval(timer);
  }, [props.src, props.onVisualSample, composed]);
  React.useEffect(() => {
    if (element.current) element.current.volume = playbackVolume(props.volume);
  }, [props.volume, composed]);
  React.useEffect(() => {
    if (!composed || !props.ambilight || !element.current || !ambient.current) return;
    return observeAmbientVideo(
      element.current,
      ambient.current,
      props.poster,
      context.viewport.reducedMotion,
    );
  }, [composed, props.ambilight, props.poster, context.viewport.reducedMotion]);
  const reportSize = (event: React.SyntheticEvent<HTMLVideoElement>) => {
    const { videoWidth: width, videoHeight: height } = event.currentTarget;
    if (width > 0 && height > 0)
      setSize((old) => (old?.width === width && old.height === height ? old : { width, height }));
  };
  const { style } = compileStyleToReactCss(props.style ?? {}, context);
  const baseStyle = mergeSurfaceStyle(style, props.surfaceTokens);
  const dataProps = collectDataAttrs(props.dataAttrs);
  const picture = (objectFit: 'cover' | 'contain' | 'fill') => (
    <video
      ref={attach}
      id={props.id}
      className={props.className}
      style={
        composed
          ? { display: 'block', width: '100%', height: '100%', objectFit }
          : { ...baseStyle, objectFit }
      }
      src={props.src}
      poster={props.poster}
      autoPlay={props.autoPlay}
      muted={props.muted}
      playsInline={props.playsInline}
      loop={props.loop}
      controls={props.controls}
      preload={props.preload}
      data-haus-kind="video"
      {...dataProps}
      onTimeUpdate={
        props.onTimeUpdate ? (event) => props.onTimeUpdate?.(wrapVideoEvent(event)) : undefined
      }
      onPlay={props.onPlay}
      onPlaying={props.onPlaying}
      onWaiting={props.onWaiting}
      onPause={props.onPause}
      onEnded={props.onEnded}
      onLoadedMetadata={(event) => {
        reportSize(event);
        props.onLoadedMetadata?.(wrapVideoEvent(event));
      }}
      onResize={reportSize}
      onSeeked={props.onSeeked ? (event) => props.onSeeked?.(wrapVideoEvent(event)) : undefined}
      onLoadedData={(event) => {
        reportSize(event);
        props.onLoadedData?.(wrapVideoEvent(event));
      }}
      onError={props.onError ? (event) => props.onError?.(wrapVideoEvent(event)) : undefined}
    />
  );
  return composed ? (
    <MediaComposition
      id={props.id}
      dataAttrs={{ ...props.dataAttrs, 'data-haus-video-composition': true }}
      size={size}
      onPictureBounds={props.onPictureBounds}
      objectFit={props.objectFit}
      ambilight={props.ambilight}
      options={props.composition ?? {}}
      style={props.style}
      picture={picture}
      ambient={
        <canvas
          ref={ambient}
          width={64}
          height={36}
          aria-hidden
          style={{ display: 'block', width: '100%', height: '100%' }}
        />
      }
    />
  ) : (
    picture(props.objectFit ?? 'contain')
  );
}
