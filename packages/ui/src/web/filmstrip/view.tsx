/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { Box, CanvasSurface, Pressable, Text } from '../../primitives/index.js';
import type { HostCameraFilmstripProps } from '../../renderers/camera/filmstrip.js';
import { useDomFilmstrip } from './use-filmstrip.js';
import { ensureFilmstripStyle } from './style.js';
const formatter = new Intl.DateTimeFormat(undefined, {
  weekday: 'short',
  hour: '2-digit',
  minute: '2-digit',
});
const stamp = (at: number) => formatter.format(at);

export function DomCameraFilmstrip(props: HostCameraFilmstripProps) {
  ensureFilmstripStyle();
  const {
    scroll,
    canvas,
    layout,
    range,
    motion,
    suppressClickUntil,
    directInput,
    nativeLeft,
    dirty,
    wake,
    drag,
    userInput,
  } = useDomFilmstrip(props);
  return (
    <Box className="history-canvas-shell">
      <CanvasSurface canvasRef={canvas} ariaHidden />
      <Box
        className="history-canvas-viewport"
        boxRef={scroll}
        tabIndex={0}
        role="group"
        ariaLabel="Recording timeline. Use arrow keys to choose a clip."
        onScroll={(event) => {
          nativeLeft.current = event.scrollLeft;
          dirty.current = true;
          wake.current();
          if (!directInput.current && motion.current.interacting(performance.now()))
            userInput(nativeLeft.current);
        }}
        onTouchStart={(event) => {
          directInput.current = false;
          const left = motion.current.left;
          event.currentTarget.scrollTo({ left, behavior: 'instant' });
          nativeLeft.current = left;
          event.currentTarget.setChildStyleProperty('--filmstrip-subpixel', '0px');
          userInput(left);
        }}
        onTouchMove={() => userInput(nativeLeft.current)}
        onKeyDown={(event) => {
          if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
          event.preventDefault();
          const direction = event.key === 'ArrowLeft' || event.key === 'End' ? -1 : 1;
          let index =
            event.key === 'Home'
              ? -1
              : event.key === 'End'
                ? layout.items.length
                : props.selected
                  ? (layout.byId.get(props.selected.id) ?? layout.items.length)
                  : layout.items.length;
          let next: (typeof layout.items)[number] | undefined;
          for (index += direction; index >= 0 && index < layout.items.length; index += direction) {
            const item = layout.items[index];
            if (item.type === 'recording' && item.event.status === 'ready') {
              next = item;
              break;
            }
          }
          motion.current.follow();
          if (next?.type === 'recording') props.onSelect(next.event.id);
        }}
        onPointerDownEvent={(event) => {
          if (event.pointerType === 'mouse' && event.button === 0) {
            directInput.current = true;
            drag.current = { x: event.clientX, left: motion.current.left, moved: false };
          }
        }}
        onPointerMoveEvent={(event) => {
          const start = drag.current;
          if (!start || !event.buttons) return;
          const delta = event.clientX - start.x;
          if (Math.abs(delta) < 4 && !start.moved) return;
          start.moved = true;
          event.setPointerCapture();
          const next = Math.max(0, Math.min(layout.size, start.left - delta));
          userInput(next);
        }}
        onPointerUpEvent={(event) => {
          if (drag.current?.moved) {
            userInput();
            suppressClickUntil.current = performance.now() + 150;
          }
          drag.current = null;
          if (event.hasPointerCapture()) event.releasePointerCapture();
        }}
        onPointerCancel={() => {
          drag.current = null;
        }}
      >
        <Box
          className="history-canvas-stage"
          surfaceTokens={{ width: `calc(100% + ${layout.size}px)` }}
        >
          {layout.items.slice(range.start, range.end).map((item, local) => {
            const index = range.start + local;
            return item.type === 'recording' ? (
              <Pressable
                key={item.event.id}
                className="history-canvas-hit-target"
                surfaceTokens={{
                  left: `calc(var(--filmstrip-pad) + ${layout.offsets[index]}px)`,
                  width: layout.widths[index],
                }}
                ariaLabel={`${item.event.kinds.join(', ')} at ${stamp(item.event.startAt)}`}
                ariaCurrent={props.selected?.id === item.event.id ? true : undefined}
                disabled={item.event.status !== 'ready'}
                onPress={() => {
                  if (performance.now() < suppressClickUntil.current) return;
                  motion.current.follow();
                  props.onSelect(item.event.id);
                }}
              />
            ) : (
              <Text
                key={`offline-${item.period.startAt}`}
                className="history-canvas-offline-label"
                surfaceTokens={{
                  left: `calc(var(--filmstrip-pad) + ${layout.offsets[index]}px)`,
                  width: layout.widths[index],
                }}
                title={`${item.periods && item.periods > 1 ? `${item.periods} observed offline periods` : 'Camera offline'} · ${stamp(item.period.startAt)}–${stamp(item.period.endAt)}`}
              />
            );
          })}
        </Box>
      </Box>
    </Box>
  );
}
