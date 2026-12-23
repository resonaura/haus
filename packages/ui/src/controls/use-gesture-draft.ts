/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useCallback, useEffect, useRef, useState } from 'react';
import type { HostSurfacePointerEvent } from '@kgx/host';

/** The part of a slider that a draft takes over. */
export interface DraftSlider {
  readonly value: number;
  readonly onChange: (value: number) => void;
  readonly onChangeEnd: (value: number) => void;
  readonly onEditingChanged: (held: boolean) => void;
}

/**
 * What a control shows while a person turns it. A device goes on telling how it is, and what it says
 * in the middle of a gesture must not pull the control from under the finger. The report is shown
 * when the finger is gone, and a control that cannot be used any more lets go by itself.
 */
export function useGestureDraft<T>(
  reported: T,
  enabled: boolean,
  same: (a: T, b: T) => boolean = Object.is,
) {
  const [draft, setDraft] = useState<{ readonly value: T }>();
  const held = useRef(false);
  const last = useRef(reported);
  const change = useCallback((value: T) => setDraft({ value }), []);
  const hold = useCallback((now: boolean) => {
    held.current = now;
    // A finger that has not moved yet holds the value that it came down on.
    setDraft(now ? { value: last.current } : undefined);
  }, []);
  useEffect(() => {
    if (same(last.current, reported)) return;
    last.current = reported;
    if (!held.current) setDraft(undefined);
  }, [reported, same]);
  useEffect(() => {
    if (!enabled) hold(false);
  }, [enabled, hold]);
  return {
    shown: draft ? draft.value : reported,
    drafted: draft !== undefined,
    // A slider says where it came to rest after it was let go, and where it was before when the
    // system took the finger away. Neither is a draft any more.
    change: useCallback((value: T) => void (held.current && change(value)), [change]),
    hold,
  };
}

/** A slider whose value is sent once, when it is let go. */
export function useSliderDraft(
  reported: number,
  enabled: boolean,
  commit: (value: number) => void,
): { readonly shown: number; readonly slider: DraftSlider } {
  const { shown, change, hold } = useGestureDraft(reported, enabled);
  const onChangeEnd = (value: number) => {
    hold(false);
    commit(value);
  };
  return { shown, slider: { value: shown, onChange: change, onChangeEnd, onEditingChanged: hold } };
}

/** The same for a surface of its own, which reads a value from the place of a finger. */
export function useDragDraft<T>({
  reported,
  enabled,
  same,
  read,
  commit,
}: {
  readonly reported: T;
  readonly enabled: boolean;
  readonly same?: (a: T, b: T) => boolean;
  readonly read: (event: HostSurfacePointerEvent) => T;
  readonly commit: (value: T) => void;
}) {
  const { shown, drafted, change, hold } = useGestureDraft(reported, enabled, same);
  const pointer = useRef<number | null>(null);
  const end = useCallback(() => {
    pointer.current = null;
    hold(false);
  }, [hold]);
  useEffect(() => {
    if (!enabled) pointer.current = null;
  }, [enabled]);
  return {
    shown,
    drafted,
    surface: {
      onPointerDownEvent: enabled
        ? (event: HostSurfacePointerEvent) => {
            // A second finger does not take the control from the first one.
            if (pointer.current !== null) return;
            pointer.current = event.pointerId;
            event.setPointerCapture();
            hold(true);
            change(read(event));
          }
        : undefined,
      onPointerMoveEvent: enabled
        ? (event: HostSurfacePointerEvent) => {
            if (pointer.current === event.pointerId) change(read(event));
          }
        : undefined,
      onPointerUpEvent: enabled
        ? (event: HostSurfacePointerEvent) => {
            if (pointer.current !== event.pointerId) return;
            if (event.hasPointerCapture()) event.releasePointerCapture();
            const value = read(event);
            end();
            commit(value);
          }
        : undefined,
      onPointerCancel: end,
    },
  };
}
