/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { useCallback, useEffect, useRef } from 'react';
import { SAFE_DEFAULT_STARTUP_VOLUME_PCT } from '@haus/core/media';
import { HausSlider } from '../../primitives/index.js';

/**
 * Throttles continuous slider drag changes (~50ms) so hardware/DSP volume responds smoothly
 * without flooding the Hub, while always flushing the final committed value on `onChangeEnd`.
 */
export function useThrottledLiveCallback(
  handler: ((value: number) => void) | undefined,
  intervalMs = 50,
): {
  readonly onLiveChange: ((value: number) => void) | undefined;
  readonly onCommitChange: ((value: number) => void) | undefined;
} {
  const handlerRef = useRef(handler);
  handlerRef.current = handler;
  const lastEmitAtRef = useRef(0);
  const lastValueRef = useRef<number | undefined>(undefined);
  const pendingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingValRef = useRef<number | undefined>(undefined);

  useEffect(() => {
    return () => {
      if (pendingTimerRef.current) {
        clearTimeout(pendingTimerRef.current);
        pendingTimerRef.current = null;
      }
    };
  }, []);

  const onLiveChange = useCallback(
    (value: number) => {
      const fn = handlerRef.current;
      if (!fn) return;
      const now = Date.now();
      const rounded = Math.round(value);
      lastValueRef.current = rounded;
      const elapsed = now - lastEmitAtRef.current;
      if (elapsed >= intervalMs) {
        if (pendingTimerRef.current) {
          clearTimeout(pendingTimerRef.current);
          pendingTimerRef.current = null;
        }
        lastEmitAtRef.current = now;
        fn(rounded);
        return;
      }
      pendingValRef.current = rounded;
      if (!pendingTimerRef.current) {
        pendingTimerRef.current = setTimeout(() => {
          pendingTimerRef.current = null;
          const v = pendingValRef.current;
          pendingValRef.current = undefined;
          if (v !== undefined) {
            lastEmitAtRef.current = Date.now();
            handlerRef.current?.(v);
          }
        }, intervalMs - elapsed);
      }
    },
    [intervalMs],
  );

  const onCommitChange = useCallback((value: number) => {
    const fn = handlerRef.current;
    if (!fn) return;
    if (pendingTimerRef.current) {
      clearTimeout(pendingTimerRef.current);
      pendingTimerRef.current = null;
    }
    pendingValRef.current = undefined;
    const rounded = Math.round(value);
    lastEmitAtRef.current = Date.now();
    lastValueRef.current = rounded;
    fn(rounded);
  }, []);

  return {
    onLiveChange: handler ? onLiveChange : undefined,
    onCommitChange: handler ? onCommitChange : undefined,
  };
}

export function MediaVolumeSlider({
  id,
  label,
  volumePct,
  muted = false,
  size = 'sm',
  onVolume,
}: {
  readonly id: string;
  readonly label: string;
  readonly volumePct?: number;
  readonly muted?: boolean;
  readonly size?: 'sm' | 'md';
  readonly onVolume?: (volumePct: number) => void;
}) {
  const { onLiveChange, onCommitChange } = useThrottledLiveCallback(onVolume, 50);
  const safeVal =
    volumePct !== undefined && Number.isFinite(volumePct)
      ? Math.max(0, Math.min(100, Math.round(volumePct)))
      : SAFE_DEFAULT_STARTUP_VOLUME_PCT;
  const valueLabel = muted
    ? 'Muted'
    : volumePct !== undefined && Number.isFinite(volumePct)
      ? `${Math.round(volumePct)}%`
      : `Safe ${SAFE_DEFAULT_STARTUP_VOLUME_PCT}%`;

  return (
    <HausSlider
      id={id}
      label={label}
      valueLabel={valueLabel}
      value={safeVal}
      min={0}
      max={100}
      size={size}
      onChange={onLiveChange}
      onChangeEnd={onCommitChange}
    />
  );
}
