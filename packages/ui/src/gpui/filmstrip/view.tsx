/* @jsxImportSource @gpuix/react */
/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { recordingSeek } from '@haus/core/transport';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useMotionValue, type EventPayload } from '@gpuix/react';
import type { HostCameraFilmstripProps } from '../../renderers/camera/filmstrip.js';
import {
  filmstripIndex,
  filmstripLayout,
  filmstripOverflow,
  filmstripRange,
  filmstripTarget,
} from '../../controls/camera/layout.js';
import {
  FilmstripMotion,
  FilmstripPlayback,
  FilmstripRaster,
} from '../../controls/camera/motion.js';
import { FilmstripClock } from '../../controls/camera/clock.js';
import { paintFilmstrip } from '../../controls/camera/paint.js';
import { useHausDialogAnimating } from '../../primitives/dialog-motion.js';
import { GpuiCanvas } from '../canvas/surface.js';
import type { GpuiCanvasElement } from '../canvas/element.js';
import { NativeFilmstripThumbnails } from './thumbnails.js';

const BUFFER = 64;

export function GpuiCameraFilmstrip({
  props,
  reducedMotion,
  dpr,
}: {
  readonly props: HostCameraFilmstripProps;
  readonly reducedMotion: boolean;
  readonly dpr: number;
}) {
  const layout = useMemo(
    () => filmstripLayout(props.events, props.offline),
    [props.events, props.offline],
  );
  const latest = useRef({ props, layout });
  latest.current = { props, layout };
  const dialogAnimating = useHausDialogAnimating();
  const animatingRef = useRef(dialogAnimating);
  animatingRef.current = dialogAnimating;
  const wake = useRef(() => undefined as void);
  useEffect(() => wake.current(), [layout, props.selected?.id, props.playback, props.appearance]);
  useEffect(() => {
    if (!dialogAnimating) wake.current();
  }, [dialogAnimating]);
  const canvas = useRef<GpuiCanvasElement | null>(null);
  const bounds = useRef({ x: 0, width: 0 });
  const drag = useRef<{ x: number; left: number; moved: boolean } | undefined>(undefined);
  const model = useRef(new FilmstripMotion());
  const playback = useRef(new FilmstripPlayback());
  const pendingScroll = useRef<HostCameraFilmstripProps['scrollTarget']>(undefined);
  const translate = useMotionValue(0);
  const [width, setWidth] = useState(0);
  const ratio = Math.max(1, Math.min(2, dpr));
  useEffect(() => {
    pendingScroll.current = undefined;
    model.current.follow();
    playback.current.finish();
    wake.current();
  }, [props.followRevision]);
  useEffect(() => {
    if (!props.scrollTarget) return;
    pendingScroll.current = props.scrollTarget;
    playback.current.finish();
    wake.current();
  }, [props.scrollTarget?.revision]);
  useEffect(() => {
    if (!width) return;
    const raster = new FilmstripRaster(BUFFER);
    const clock = new FilmstripClock();
    let dirty = true,
      previous = performance.now(),
      key = '',
      lastSelected: string | undefined;
    let data = latest.current.layout;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let closed = false;
    const schedule = () => {
      if (!closed && !animatingRef.current && timer === undefined) timer = setTimeout(tick, 16);
    };
    const pool = new NativeFilmstripThumbnails(
      (id, signal) => latest.current.props.thumbnailSource?.(id, signal) ?? '',
      () => {
        dirty = true;
        schedule();
      },
    );
    const tick = () => {
      timer = undefined;
      if (animatingRef.current) return;
      const { props: current, layout } = latest.current;
      const now = performance.now(),
        delta = now - previous;
      previous = now;
      if (data !== layout) {
        const oldIndex = filmstripIndex(data, model.current.left);
        const anchor = data.items[oldIndex];
        if (anchor?.type === 'recording') {
          const newIndex = layout.byId.get(anchor.event.id);
          if (newIndex !== undefined) {
            const shift = layout.offsets[newIndex] - data.offsets[oldIndex];
            model.current.shift(shift);
            if (drag.current) drag.current.left += shift;
          }
        }
        data = layout;
        dirty = true;
        key = '';
      }
      if (pendingScroll.current) {
        const target = filmstripTarget(layout, pendingScroll.current.eventId, 0, 1);
        pendingScroll.current = undefined;
        model.current.scrollTo(target);
        dirty = true;
      }
      const actual = current.readPlaybackClock?.();
      const duration =
        actual?.duration || current.playback.duration || current.selected?.duration || 1;
      const seconds = clock.sample({
        id: current.selected?.id,
        now,
        duration,
        seconds: actual?.seconds ?? current.playback.seconds,
        advancing: actual ? actual.playing && actual.ready : current.playback.playing,
        paused: !(actual?.playing ?? current.playback.playing),
      });
      const update = model.current.step({
        now,
        delta,
        target: filmstripTarget(layout, current.selected?.id, seconds, duration),
        nativeLeft: model.current.left,
        dragging: Boolean(drag.current?.moved),
        playing: current.playback.playing,
        reduced: reducedMotion,
        live: !current.selected,
        width,
      });
      const { left } = update;
      current.onOverflowChange?.(filmstripOverflow(layout, left, width));
      if (update.seek && update.settled) {
        const item = layout.items[filmstripIndex(layout, left)];
        const index = item?.type === 'recording' ? layout.byId.get(item.event.id) : undefined;
        const resume = playback.current.finish();
        if (item?.type === 'recording' && item.event.status === 'ready' && index !== undefined) {
          const at = recordingSeek(
            ((left - layout.offsets[index]) / layout.widths[index]) * item.event.duration,
            item.event.duration,
          );
          current.onScrub(item.event.id, at, resume);
        } else if (update.settled && current.selected)
          current.onScrub(current.selected.id, seconds, resume);
      }
      const range = filmstripRange(layout, left, width, 180);
      const nextKey = `${range.start}:${range.end}`;
      if (key !== nextKey) {
        key = nextKey;
        pool.setVisible(
          layout.items
            .slice(range.start, range.end)
            .flatMap((item) => (item.type === 'recording' ? [item.event.id] : [])),
        );
        if (range.start <= 1 && current.hasEarlier && !current.loading) current.onEarlier?.();
        if (range.end >= layout.items.length - 1 && current.hasLater && !current.loading)
          current.onLater?.();
      }
      const position = raster.sample(left);
      translate.set(-position.fraction);
      if (
        dirty ||
        position.shouldPaint ||
        lastSelected !== current.selected?.id ||
        pool.fading(now)
      ) {
        const context = canvas.current?.getContext('2d');
        if (!context) return;
        context.setTransform(ratio, 0, 0, ratio, 0, 0);
        paintFilmstrip(
          context,
          layout,
          width + BUFFER * 2,
          position.pixel,
          current.selected?.id,
          (id) => pool.get(id, now),
          width / 2 + BUFFER,
          current.appearance,
        );
        dirty = false;
        lastSelected = current.selected?.id;
      }
      if (update.animating || (current.selected && current.playback.playing) || pool.fading(now))
        schedule();
    };
    wake.current = schedule;
    tick();
    return () => {
      closed = true;
      clearTimeout(timer);
      wake.current = () => undefined;
      pool.dispose();
    };
  }, [width, ratio, reducedMotion, translate, props.appearance]);

  const gesture = (left: number) => {
    const { props: current, layout } = latest.current;
    playback.current.begin(!current.selected || current.playback.playing);
    current.onScrubStart?.();
    model.current.gesture(performance.now(), Math.max(0, Math.min(layout.size, left)));
    wake.current();
  };
  const pointerDown = (event: EventPayload) => {
    if (event.button !== 0 || event.x === undefined) return;
    drag.current = { x: event.x, left: model.current.left, moved: false };
  };
  const pointerMove = (event: EventPayload) => {
    const start = drag.current;
    if (!start || event.x === undefined) return;
    if (event.pressedButton !== 0) {
      drag.current = undefined;
      return;
    }
    if (Math.abs(event.x - start.x) >= 4) start.moved = true;
    if (start.moved) gesture(start.left - (event.x - start.x));
  };
  const pointerUp = (event: EventPayload) => {
    const start = drag.current;
    drag.current = undefined;
    if (!start || start.moved || event.x === undefined) return;
    const { props: current, layout } = latest.current;
    const at = model.current.left + event.x - bounds.current.x - width / 2;
    const item = layout.items[filmstripIndex(layout, at)];
    if (item?.type === 'recording' && item.event.status === 'ready') {
      model.current.follow();
      current.onSelect(item.event.id);
    }
  };
  return (
    <div
      role="group"
      aria-label="Recording timeline. Drag or use arrow keys to choose a clip."
      style={{ position: 'relative', width: '100%', height: 48, overflow: 'hidden' }}
      onLayout={(event: EventPayload) => {
        bounds.current = { x: event.x ?? 0, width: event.width ?? 0 };
        if (event.width && Math.abs(event.width - width) > 0.5) setWidth(event.width);
      }}
      onMouseLeave={() => {
        drag.current = undefined;
      }}
    >
      <div
        style={{
          position: 'absolute',
          left: -BUFFER,
          top: 0,
          width: width + BUFFER * 2,
          height: 48,
          motionBind: translate.bind('translateX'),
        }}
      >
        <GpuiCanvas
          canvas={{
            id: 'camera-history-filmstrip',
            role: 'group',
            canvasRef: canvas,
            width: Math.ceil((width + BUFFER * 2) * ratio),
            height: Math.ceil(48 * ratio),
            tabIndex: 0,
            ariaLabel: 'Recording timeline',
          }}
          style={{ width: '100%', height: 48 }}
          onPointerDown={pointerDown}
          onPointerMove={pointerMove}
          onPointerUp={pointerUp}
          onWheel={(event) => {
            const dx = event.deltaX ?? 0,
              dy = event.deltaY ?? 0;
            gesture(
              model.current.left -
                (Math.abs(dx) > Math.abs(dy) ? dx : dy) * (event.precise ? 1 : 16),
            );
          }}
          onRawKeyDown={(event) => {
            const key = event.key?.toLowerCase();
            if (!key || !['left', 'right', 'home', 'end'].includes(key)) return;
            event.preventDefault();
            const ready = latest.current.layout.items.flatMap((item) =>
              item.type === 'recording' && item.event.status === 'ready' ? [item.event] : [],
            );
            const index = ready.findIndex((item) => item.id === latest.current.props.selected?.id);
            const next =
              key === 'home'
                ? ready[0]
                : key === 'end'
                  ? ready.at(-1)
                  : ready[
                      Math.max(
                        0,
                        Math.min(
                          ready.length - 1,
                          (index < 0 ? ready.length : index) + (key === 'left' ? -1 : 1),
                        ),
                      )
                    ];
            if (next) {
              model.current.follow();
              latest.current.props.onSelect(next.id);
            }
          }}
        />
      </div>
      <div
        style={{
          position: 'absolute',
          left: width / 2,
          top: 3,
          width: 2,
          height: 42,
          borderRadius: 1,
          backgroundColor: '#ffffffdc',
          pointerEvents: 'none',
        }}
      />
    </div>
  );
}
