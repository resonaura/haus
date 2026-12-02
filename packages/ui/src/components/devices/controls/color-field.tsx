/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { useEffect, useRef, useState } from 'react';
import {
  fieldRatioToHs,
  hsToFieldRatio,
  hsvToRgbTriplet,
  type RgbTriplet,
} from '@haus/core/optimistic';
import { corners, pct, px, rgba } from '../../../ir/geometry.js';
import { SolidMaterial } from '../../../ir/materials.js';
import { useHausUi } from '../../../primitives/context.js';
import { Box, VectorGraphic } from '../../../primitives/index.js';
import type { HostKeyEvent, HostSurfacePointerEvent } from '../../../renderers/host.js';

const SPECTRUM_FIELD_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 360 150" preserveAspectRatio="none">' +
  '<defs>' +
  '<linearGradient id="hausHue" x1="0%" y1="0%" x2="100%" y2="0%">' +
  '<stop offset="0%" stop-color="#FF2D2D"/>' +
  '<stop offset="17%" stop-color="#FFE600"/>' +
  '<stop offset="33%" stop-color="#2BFF2B"/>' +
  '<stop offset="50%" stop-color="#00F0FF"/>' +
  '<stop offset="67%" stop-color="#1E3FFF"/>' +
  '<stop offset="83%" stop-color="#F02DFF"/>' +
  '<stop offset="100%" stop-color="#FF2D2D"/>' +
  '</linearGradient>' +
  '<linearGradient id="hausSat" x1="0%" y1="0%" x2="0%" y2="100%">' +
  '<stop offset="0%" stop-color="#FFFFFF" stop-opacity="1"/>' +
  '<stop offset="100%" stop-color="#FFFFFF" stop-opacity="0"/>' +
  '</linearGradient>' +
  '</defs>' +
  '<rect x="0" y="0" width="360" height="150" fill="url(#hausHue)"/>' +
  '<rect x="0" y="0" width="360" height="150" fill="url(#hausSat)"/>' +
  '</svg>';

/**
 * 2D Hue x Saturation spectrum plane (top = S 0% white, bottom = S 100% vivid chroma).
 */
export function HueSaturationField({
  id,
  hue,
  saturation,
  height = 148,
  disabled,
  onCommitHs,
}: {
  readonly id: string;
  readonly hue: number;
  readonly saturation: number;
  readonly height?: number;
  readonly disabled: boolean;
  readonly onCommitHs: (hue: number, saturation: number, rgb: RgbTriplet) => void;
}) {
  const { theme } = useHausUi();
  const dark = theme.mode === 'dark';
  const [draftHs, setDraftHs] = useState<{ hue: number; saturation: number }>();
  const [fieldSize, setFieldSize] = useState({ width: 320, height });
  const pointerRef = useRef<number | null>(null);

  useEffect(() => {
    setDraftHs(undefined);
  }, [hue, saturation]);

  const activeHs = draftHs ?? { hue, saturation };
  const [r, g, b] = hsvToRgbTriplet(activeHs.hue, activeHs.saturation);
  const { ratioX, ratioY } = hsToFieldRatio(activeHs.hue, activeHs.saturation);
  const reticleSize = 22;
  const reticleLeft = Math.max(
    4,
    Math.min(fieldSize.width - reticleSize - 4, ratioX * (fieldSize.width - reticleSize)),
  );
  const reticleTop = Math.max(
    4,
    Math.min(fieldSize.height - reticleSize - 4, ratioY * (fieldSize.height - reticleSize)),
  );
  const interactive = !disabled;

  const hsFromPointer = (event: HostSurfacePointerEvent) => {
    const rx = (event.clientX - event.rect.left) / Math.max(1, event.rect.width);
    const ry = (event.clientY - event.rect.top) / Math.max(1, event.rect.height);
    return fieldRatioToHs(rx, ry);
  };

  const handleKeyDown = (event: HostKeyEvent) => {
    if (!interactive) return;
    const step = event.shiftKey ? 15 : 5;
    let nextHue = activeHs.hue;
    let nextSat = activeHs.saturation;
    if (event.key === 'ArrowRight') nextHue = (activeHs.hue + step) % 360;
    else if (event.key === 'ArrowLeft') nextHue = (activeHs.hue - step + 360) % 360;
    else if (event.key === 'ArrowDown') nextSat = Math.min(100, activeHs.saturation + step);
    else if (event.key === 'ArrowUp') nextSat = Math.max(0, activeHs.saturation - step);
    else return;
    event.preventDefault();
    onCommitHs(nextHue, nextSat, hsvToRgbTriplet(nextHue, nextSat));
  };

  return (
    <Box
      id={id}
      role="slider"
      ariaLabel={`Color picker, hue ${activeHs.hue} degrees, saturation ${activeHs.saturation} percent`}
      disabled={disabled}
      tabIndex={interactive ? 0 : -1}
      onLayout={(layout) => {
        if (layout.width > 0 && layout.height > 0) setFieldSize(layout);
      }}
      style={{
        layout: {
          width: pct(100),
          height: px(height),
          position: 'relative',
          overflow: 'hidden',
        },
        corners: corners(16),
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
              setDraftHs(hsFromPointer(event));
            }
          : undefined
      }
      onPointerMoveEvent={
        interactive
          ? (event) => {
              if (pointerRef.current !== event.pointerId) return;
              setDraftHs(hsFromPointer(event));
            }
          : undefined
      }
      onPointerUpEvent={
        interactive
          ? (event) => {
              if (pointerRef.current !== event.pointerId) return;
              pointerRef.current = null;
              if (event.hasPointerCapture()) event.releasePointerCapture();
              const next = hsFromPointer(event);
              setDraftHs(undefined);
              onCommitHs(next.hue, next.saturation, hsvToRgbTriplet(next.hue, next.saturation));
            }
          : undefined
      }
      onPointerCancel={() => {
        pointerRef.current = null;
        setDraftHs(undefined);
      }}
    >
      <VectorGraphic
        viewWidth={360}
        viewHeight={150}
        width="100%"
        height={height}
        preserveAspectRatio="none"
        preserveColors
        ariaHidden
        rawSvgMarkup={SPECTRUM_FIELD_SVG}
      />
      <Box
        style={{
          layout: {
            position: 'absolute',
            inset: { left: px(reticleLeft), top: px(reticleTop) },
            width: px(reticleSize),
            height: px(reticleSize),
          },
          corners: corners(reticleSize / 2, 'round'),
          material: new SolidMaterial(rgba(r, g, b, 1)),
          border: { width: 2.5, color: rgba(255, 255, 255, 0.96) },
          shadows: [{ offsetX: 0, offsetY: 2, blurRadius: 8, color: rgba(0, 0, 0, 0.45) }],
        }}
      />
    </Box>
  );
}
