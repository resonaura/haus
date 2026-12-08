/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { useEffect, useRef, useState } from 'react';
import { clampBrightnessPct, type RgbTriplet } from '@haus/core/optimistic';
import { colorToken, corners, insets, mixColor, pct, px, rgba } from '../../../ir/geometry.js';
import { SolidMaterial } from '../../../ir/materials.js';
import { useHausUi } from '../../../primitives/context.js';
import { GlassRim } from '../../../primitives/glass-rim.js';
import { Box, Pressable, Stack, Text, TextInput } from '../../../primitives/index.js';
import { resolveColorToCss } from '../../../renderers/contract.js';
import type { HostKeyEvent, HostSurfacePointerEvent } from '../../../renderers/host.js';
import { UiIcon } from '../../icon.js';

export type BrightnessTrackVariant = 'desktop' | 'quick' | 'compact';

const TRACK_DIMENSIONS: Readonly<
  Record<BrightnessTrackVariant, { w: number; h: number; r: number }>
> = {
  desktop: { w: 120, h: 232, r: 30 },
  quick: { w: 132, h: 248, r: 32 },
  compact: { w: 96, h: 142, r: 24 },
};

function relativeLuminance(rgb: RgbTriplet): number {
  const linear = rgb.map((ch) => {
    const s = Math.max(0, Math.min(255, ch)) / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * (linear[0] ?? 0) + 0.7152 * (linear[1] ?? 0) + 0.0722 * (linear[2] ?? 0);
}

/**
 * Apple Home-inspired vertical filled brightness control with integrated power button
 * at the bottom of the pill and tap-to-edit percentage readout above.
 */
export function VerticalBrightnessControl({
  id,
  variant = 'desktop',
  isOn,
  brightnessPct,
  appearanceRgb,
  canToggle,
  canDim,
  disabled,
  onToggle,
  onCommitBrightness,
}: {
  readonly id: string;
  readonly variant?: BrightnessTrackVariant;
  readonly isOn: boolean;
  readonly brightnessPct: number;
  readonly appearanceRgb: RgbTriplet;
  readonly canToggle: boolean;
  readonly canDim: boolean;
  readonly disabled: boolean;
  readonly onToggle?: () => void;
  readonly onCommitBrightness?: (pctValue: number) => void;
}) {
  const { theme, haptics } = useHausUi();
  const dark = theme.mode === 'dark';
  const [draftPct, setDraftPct] = useState<number>();
  const [editing, setEditing] = useState(false);
  const [editText, setEditText] = useState('');
  const dragPointerRef = useRef<number | null>(null);
  const lastDraftRef = useRef<number>(brightnessPct);

  useEffect(() => {
    setDraftPct(undefined);
  }, [brightnessPct, isOn]);

  const dims = TRACK_DIMENSIONS[variant];
  const shownPct = clampBrightnessPct(draftPct ?? (isOn ? brightnessPct : 0));
  const fillRgb: RgbTriplet = isOn || (draftPct ?? 0) > 0 ? appearanceRgb : [128, 128, 134];
  const fillColor = rgba(
    fillRgb[0],
    fillRgb[1],
    fillRgb[2],
    isOn || (draftPct ?? 0) > 0 ? 0.96 : 0.35,
  );
  const fillLuminance = relativeLuminance(fillRgb);
  const highLum = (isOn || (draftPct ?? 0) > 0) && shownPct >= 18 && fillLuminance > 0.44;
  const trackBg = dark ? rgba(44, 44, 48, 0.92) : rgba(226, 226, 232, 0.95);
  const borderCol = dark ? rgba(255, 255, 255, 0.11) : rgba(0, 0, 0, 0.08);

  const powerOnFill = shownPct >= 14;
  const powerBg = powerOnFill
    ? highLum
      ? rgba(0, 0, 0, 0.12)
      : rgba(255, 255, 255, 0.18)
    : dark
      ? rgba(255, 255, 255, 0.08)
      : rgba(0, 0, 0, 0.06);
  const powerInk = powerOnFill
    ? highLum
      ? rgba(24, 24, 28, 0.92)
      : rgba(255, 255, 255, 0.96)
    : isOn
      ? colorToken('textPrimary')
      : colorToken('textSecondary');

  const computePctFromPointer = (event: HostSurfacePointerEvent): number => {
    const height = Math.max(1, event.rect.height);
    const offset = event.clientY - event.rect.top;
    const raw = Math.round((1 - offset / height) * 100);
    return clampBrightnessPct(raw);
  };

  const commitBrightnessValue = (next: number) => {
    const clamped = clampBrightnessPct(next);
    const changed = clamped !== brightnessPct;
    setDraftPct(undefined);
    if (canDim && onCommitBrightness) {
      if (!disabled && changed) haptics?.perform('detent');
      onCommitBrightness(clamped);
    }
  };

  const startEditing = () => {
    if (disabled || !canDim || !onCommitBrightness) return;
    setEditText(String(shownPct));
    setEditing(true);
  };

  const submitEdit = () => {
    setEditing(false);
    const parsed = Number.parseInt(editText.replace(/[^\d]/g, ''), 10);
    if (Number.isFinite(parsed)) {
      commitBrightnessValue(parsed);
    }
  };

  const handleSliderKeyDown = (event: HostKeyEvent) => {
    if (disabled || !canDim) return;
    const step = event.shiftKey ? 10 : 5;
    const key = event.key.toLowerCase();
    let next: number | undefined;
    if (key === 'arrowup' || key === 'up' || key === 'arrowright' || key === 'right')
      next = shownPct + step;
    else if (key === 'arrowdown' || key === 'down' || key === 'arrowleft' || key === 'left')
      next = shownPct - step;
    else if (key === 'pageup') next = shownPct + 10;
    else if (key === 'pagedown') next = shownPct - 10;
    else if (key === 'home') next = 0;
    else if (key === 'end') next = 100;
    if (next === undefined) return;
    event.preventDefault();
    commitBrightnessValue(next);
  };

  // Power-only compact fallback button when dimming is not supported.
  if (!canDim) {
    const circleSize = variant === 'compact' ? 88 : 108;
    const surface = colorToken('surfaceElevated');
    const ink = isOn
      ? mixColor(colorToken('ink'), rgba(fillRgb[0], fillRgb[1], fillRgb[2], 1), 0.35)
      : colorToken('textSecondary');
    return (
      <Stack align="center" gapPx={10}>
        <Text size={variant === 'compact' ? 20 : 26} weight={700}>
          {isOn ? 'On' : 'Off'}
        </Text>
        <Pressable
          id={`${id}-power`}
          ariaLabel={isOn ? 'Turn off' : 'Turn on'}
          ariaPressed={isOn}
          disabled={disabled || !canToggle}
          onActivate={() => onToggle?.()}
          style={{
            layout: {
              width: px(circleSize),
              height: px(circleSize),
              alignItems: 'center',
              justifyContent: 'center',
              position: 'relative',
            },
            corners: corners(circleSize / 2, 'round'),
            material: new SolidMaterial(
              isOn ? rgba(fillRgb[0], fillRgb[1], fillRgb[2], 0.24) : surface,
            ),
            border: {
              width: 1,
              color: isOn ? rgba(fillRgb[0], fillRgb[1], fillRgb[2], 0.65) : borderCol,
            },
            opacity: disabled ? 0.5 : 1,
            transitionMs: 180,
            cursor: disabled || !canToggle ? 'default' : 'pointer',
          }}
        >
          <UiIcon
            name="power"
            size={30}
            strokeWidth={1.75}
            color={resolveColorToCss(ink, theme, false)}
          />
          <GlassRim preset="circle" radiusPx={circleSize / 2} opacity={isOn ? 0.65 : 0.4} />
        </Pressable>
      </Stack>
    );
  }

  const sliderInteractive = !disabled && canDim && Boolean(onCommitBrightness);
  const powerBtnSize = variant === 'compact' ? 38 : 44;

  return (
    <Stack align="center" gapPx={variant === 'compact' ? 8 : 12}>
      {editing ? (
        <Box style={{ layout: { width: px(78) } }}>
          <TextInput
            id={`${id}-input`}
            ariaLabel="Brightness percentage"
            value={editText}
            autoFocus
            maxLength={3}
            inputType="number"
            onChange={setEditText}
            onSubmit={submitEdit}
            onBlur={submitEdit}
          />
        </Box>
      ) : (
        <Pressable
          id={`${id}-pct`}
          ariaLabel={`Brightness ${shownPct} percent, tap to edit`}
          disabled={!sliderInteractive}
          onActivate={startEditing}
          style={{
            layout: {
              padding: insets(2, 10),
              minHeight: px(32),
              alignItems: 'center',
              justifyContent: 'center',
            },
            corners: corners(10),
            cursor: sliderInteractive ? 'text' : 'default',
            states: sliderInteractive
              ? { hover: { material: new SolidMaterial(colorToken('surfaceHover')) } }
              : undefined,
          }}
        >
          <Text
            size={variant === 'desktop' ? 28 : variant === 'quick' ? 32 : 24}
            weight={700}
            mono
            style={{ typography: { whiteSpace: 'nowrap' } }}
          >
            {`${shownPct}%`}
          </Text>
        </Pressable>
      )}

      <Box
        style={{
          layout: {
            width: px(dims.w),
            height: px(dims.h),
            position: 'relative',
            overflow: 'hidden',
          },
          material: new SolidMaterial(trackBg),
          border: { width: 1, color: borderCol },
          corners: corners(dims.r),
          opacity: disabled ? 0.55 : 1,
        }}
      >
        {/* Bottom-up brightness liquid fill */}
        <Box
          style={{
            layout: {
              position: 'absolute',
              inset: { left: px(0), right: px(0), bottom: px(0) },
              height: pct(shownPct),
              alignItems: 'center',
              padding: insets(8, 0, 0, 0),
            },
            material: new SolidMaterial(fillColor),
            transitionMs: dragPointerRef.current !== null ? undefined : 140,
          }}
        >
          {shownPct >= (variant === 'compact' ? 46 : 26) && (
            <Box
              style={{
                layout: { width: px(26), height: px(3.5) },
                material: new SolidMaterial(
                  highLum ? rgba(0, 0, 0, 0.28) : rgba(255, 255, 255, 0.45),
                ),
                corners: corners(2),
              }}
            />
          )}
        </Box>

        {/* Pointer-captured brightness scrubber overlay */}
        <Box
          id={id}
          role="slider"
          ariaLabel="Brightness"
          ariaValueMin={0}
          ariaValueMax={100}
          ariaValueNow={shownPct}
          disabled={!sliderInteractive}
          tabIndex={sliderInteractive ? 0 : -1}
          style={{
            layout: {
              position: 'absolute',
              inset: { left: px(0), right: px(0), top: px(0), bottom: px(0) },
              zIndex: 1,
            },
            cursor: sliderInteractive ? 'pointer' : 'default',
          }}
          onKeyDown={sliderInteractive ? handleSliderKeyDown : undefined}
          onPointerDownEvent={
            sliderInteractive
              ? (event) => {
                  dragPointerRef.current = event.pointerId;
                  event.setPointerCapture();
                  const next = computePctFromPointer(event);
                  lastDraftRef.current = next;
                  setDraftPct(next);
                }
              : undefined
          }
          onPointerMoveEvent={
            sliderInteractive
              ? (event) => {
                  if (dragPointerRef.current !== event.pointerId) return;
                  const next = computePctFromPointer(event);
                  lastDraftRef.current = next;
                  setDraftPct(next);
                }
              : undefined
          }
          onPointerUpEvent={
            sliderInteractive
              ? (event) => {
                  if (dragPointerRef.current !== event.pointerId) return;
                  dragPointerRef.current = null;
                  if (event.hasPointerCapture()) event.releasePointerCapture();
                  const next = computePctFromPointer(event);
                  lastDraftRef.current = next;
                  commitBrightnessValue(next);
                }
              : undefined
          }
          onPointerCancel={() => {
            dragPointerRef.current = null;
            setDraftPct(undefined);
          }}
        />

        {/* Integrated circular Power button anchored cleanly at pill bottom */}
        {canToggle && onToggle && (
          <Box
            style={{
              layout: {
                position: 'absolute',
                inset: { left: px(0), right: px(0), bottom: px(variant === 'compact' ? 10 : 14) },
                alignItems: 'center',
                justifyContent: 'center',
                zIndex: 2,
              },
            }}
          >
            <Pressable
              id={`${id}-power`}
              ariaLabel={isOn ? 'Turn off light' : 'Turn on light'}
              ariaPressed={isOn}
              disabled={disabled || !canToggle}
              onActivate={() => onToggle()}
              style={{
                layout: {
                  width: px(powerBtnSize),
                  height: px(powerBtnSize),
                  alignItems: 'center',
                  justifyContent: 'center',
                },
                corners: corners(powerBtnSize / 2, 'round'),
                material: new SolidMaterial(powerBg),
                border: {
                  width: 1,
                  color: highLum ? rgba(0, 0, 0, 0.14) : rgba(255, 255, 255, 0.2),
                },
                cursor: disabled ? 'default' : 'pointer',
                transitionMs: 160,
                states: !disabled ? { pressed: { transform: { scale: 0.94 } } } : undefined,
              }}
            >
              <UiIcon
                name="power"
                size={variant === 'compact' ? 18 : 20}
                strokeWidth={2}
                color={resolveColorToCss(powerInk, theme, false)}
              />
            </Pressable>
          </Box>
        )}

        <GlassRim preset="card" radiusPx={dims.r - 1} opacity={isOn ? 0.55 : 0.32} />
      </Box>
    </Stack>
  );
}
