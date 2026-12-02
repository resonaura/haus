/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { useEffect, useRef, useState } from 'react';
import {
  kelvinToPreviewRgb,
  quantizeKelvin,
  ratioToTemperatureKelvin,
  temperatureKelvinToRatio,
  type KelvinBounds,
} from '@haus/core/optimistic';
import { colorToken, corners, insets, pct, px, rgba } from '../../../ir/geometry.js';
import { SolidMaterial } from '../../../ir/materials.js';
import { useHausUi } from '../../../primitives/context.js';
import {
  Box,
  Pressable,
  Row,
  Stack,
  Text,
  TextInput,
  VectorGraphic,
} from '../../../primitives/index.js';
import type { HostKeyEvent, HostSurfacePointerEvent } from '../../../renderers/host.js';

const TEMP_GRADIENT_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 28" preserveAspectRatio="none">' +
  '<defs><linearGradient id="hausTemp" x1="0%" y1="0%" x2="100%" y2="0%">' +
  '<stop offset="0%" stop-color="#FF9736"/>' +
  '<stop offset="28%" stop-color="#FFCA87"/>' +
  '<stop offset="56%" stop-color="#FFF5E6"/>' +
  '<stop offset="80%" stop-color="#E6F0FF"/>' +
  '<stop offset="100%" stop-color="#A8CBFF"/>' +
  '</linearGradient></defs>' +
  '<rect x="0" y="0" width="320" height="28" fill="url(#hausTemp)"/>' +
  '</svg>';

/**
 * Compact warm-to-cool Kelvin bar with editable numeric readout and discrete/continuous snapping.
 */
export function WhiteTemperatureControl({
  id,
  kelvin,
  bounds,
  disabled,
  showBounds = true,
  onCommitKelvin,
}: {
  readonly id: string;
  readonly kelvin: number;
  readonly bounds: KelvinBounds;
  readonly disabled: boolean;
  readonly showBounds?: boolean;
  readonly onCommitKelvin: (kelvin: number) => void;
}) {
  const { theme } = useHausUi();
  const dark = theme.mode === 'dark';
  const [draftKelvin, setDraftKelvin] = useState<number>();
  const [editing, setEditing] = useState(false);
  const [editText, setEditText] = useState('');
  const [trackWidth, setTrackWidth] = useState(280);
  const pointerRef = useRef<number | null>(null);

  useEffect(() => {
    setDraftKelvin(undefined);
  }, [kelvin]);

  const shownKelvin = quantizeKelvin(draftKelvin ?? kelvin, bounds);
  const ratio = temperatureKelvinToRatio(shownKelvin, bounds);
  const [pr, pg, pb] = kelvinToPreviewRgb(shownKelvin);
  const interactive = !disabled;
  const thumbDiameter = 22;
  const thumbLeft = Math.max(
    4,
    Math.min(trackWidth - thumbDiameter - 4, ratio * (trackWidth - thumbDiameter)),
  );

  const kelvinFromPointer = (event: HostSurfacePointerEvent) =>
    ratioToTemperatureKelvin(
      (event.clientX - event.rect.left) / Math.max(1, event.rect.width),
      bounds,
    );

  const commit = (next: number) => {
    const quantized = quantizeKelvin(next, bounds);
    setDraftKelvin(undefined);
    onCommitKelvin(quantized);
  };

  const commitEdit = () => {
    setEditing(false);
    const parsed = Number.parseInt(editText.replace(/[^\d]/g, ''), 10);
    if (Number.isFinite(parsed)) commit(parsed);
  };

  const handleKeyDown = (event: HostKeyEvent) => {
    if (!interactive) return;
    const step = event.shiftKey ? 500 : (bounds.step ?? 100);
    let next: number | undefined;
    if (event.key === 'ArrowRight' || event.key === 'ArrowUp') next = shownKelvin + step;
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') next = shownKelvin - step;
    else if (event.key === 'Home') next = bounds.minKelvin;
    else if (event.key === 'End') next = bounds.maxKelvin;
    if (next === undefined) return;
    event.preventDefault();
    commit(next);
  };

  return (
    <Stack gapPx={8} style={{ layout: { width: pct(100) } }}>
      <Row justify="between" align="center" style={{ layout: { width: pct(100) } }}>
        <Text size={13} weight={500} tone="secondary">
          Temperature
        </Text>
        {editing ? (
          <Box style={{ layout: { width: px(88) } }}>
            <TextInput
              id={`${id}-input`}
              ariaLabel="Color temperature in Kelvin"
              value={editText}
              autoFocus
              maxLength={5}
              inputType="number"
              onChange={setEditText}
              onSubmit={commitEdit}
              onBlur={commitEdit}
            />
          </Box>
        ) : (
          <Pressable
            id={`${id}-readout`}
            ariaLabel={`Temperature ${shownKelvin} Kelvin, tap to edit`}
            disabled={!interactive}
            onActivate={() => {
              if (!interactive) return;
              setEditText(String(shownKelvin));
              setEditing(true);
            }}
            style={{
              layout: { padding: insets(2, 8), minHeight: px(28), justifyContent: 'center' },
              corners: corners(8),
              cursor: interactive ? 'text' : 'default',
              states: interactive
                ? { hover: { material: new SolidMaterial(colorToken('surfaceHover')) } }
                : undefined,
            }}
          >
            <Text size={14} weight={600} mono style={{ typography: { whiteSpace: 'nowrap' } }}>
              {`${shownKelvin} K`}
            </Text>
          </Pressable>
        )}
      </Row>

      <Box
        id={id}
        role="slider"
        ariaLabel="White color temperature"
        ariaValueMin={bounds.minKelvin}
        ariaValueMax={bounds.maxKelvin}
        ariaValueNow={shownKelvin}
        disabled={disabled}
        tabIndex={interactive ? 0 : -1}
        onLayout={(layout) => {
          if (layout.width > 0) setTrackWidth(layout.width);
        }}
        style={{
          layout: {
            width: pct(100),
            height: px(28),
            position: 'relative',
            overflow: 'hidden',
          },
          corners: corners(14, 'round'),
          border: {
            width: 1,
            color: dark ? rgba(255, 255, 255, 0.14) : rgba(0, 0, 0, 0.1),
          },
          opacity: disabled ? 0.55 : 1,
          cursor: interactive ? 'pointer' : 'default',
        }}
        onKeyDown={interactive ? handleKeyDown : undefined}
        onPointerDownEvent={
          interactive
            ? (event) => {
                pointerRef.current = event.pointerId;
                event.setPointerCapture();
                setDraftKelvin(kelvinFromPointer(event));
              }
            : undefined
        }
        onPointerMoveEvent={
          interactive
            ? (event) => {
                if (pointerRef.current !== event.pointerId) return;
                setDraftKelvin(kelvinFromPointer(event));
              }
            : undefined
        }
        onPointerUpEvent={
          interactive
            ? (event) => {
                if (pointerRef.current !== event.pointerId) return;
                pointerRef.current = null;
                if (event.hasPointerCapture()) event.releasePointerCapture();
                commit(kelvinFromPointer(event));
              }
            : undefined
        }
        onPointerCancel={() => {
          pointerRef.current = null;
          setDraftKelvin(undefined);
        }}
      >
        <VectorGraphic
          viewWidth={320}
          viewHeight={28}
          width="100%"
          height={28}
          preserveAspectRatio="none"
          preserveColors
          ariaHidden
          rawSvgMarkup={TEMP_GRADIENT_SVG}
        />

        <Box
          style={{
            layout: {
              position: 'absolute',
              inset: { top: px(3), left: px(thumbLeft) },
              width: px(thumbDiameter),
              height: px(thumbDiameter),
            },
            corners: corners(thumbDiameter / 2, 'round'),
            material: new SolidMaterial(rgba(pr, pg, pb, 1)),
            border: { width: 2.5, color: rgba(255, 255, 255, 0.96) },
            shadows: [{ offsetX: 0, offsetY: 2, blurRadius: 6, color: rgba(0, 0, 0, 0.35) }],
          }}
        />
      </Box>

      {showBounds && (
        <Row justify="between" style={{ layout: { width: pct(100) } }}>
          <Text size={11} tone="muted">
            Warm
          </Text>
          <Text size={11} tone="muted">
            Cool
          </Text>
        </Row>
      )}
    </Stack>
  );
}
