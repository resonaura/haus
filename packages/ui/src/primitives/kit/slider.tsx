/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import * as React from 'react';
import { colorToken, corners, pct, px, rgba, type ColorValue } from '../../ir/geometry.js';
import { SolidMaterial } from '../../ir/materials.js';
import type { UiStyleSpec } from '../../ir/node.js';
import type { HostMotionLayerHandle } from '../../renderers/host.js';
import { sliderStyles } from '../../styles/controls.js';
import { composeStyles } from '../../styles/sheet.js';
import {
  createLensMaterial,
  SLIDER_SIZES,
  THUMB_SHADOWS,
  type ControlSize,
} from '../../tokens/controls.js';
import { useHausStyles, useHausUi } from '../context.js';
import { Box, RangeInput, Row, Text } from '../elements.js';
import { useControlSize, useControllable } from './controllable.js';
import { LensOverlay, useLensController } from './lens-overlay.js';
import { createSpring, type Spring } from './spring.js';

export interface SliderProps {
  readonly id?: string;
  readonly value?: number;
  readonly defaultValue?: number;
  readonly min?: number;
  readonly max?: number;
  readonly step?: number;
  readonly size?: ControlSize;
  readonly accentColor?: ColorValue;
  readonly disabled?: boolean;
  readonly label?: string;
  readonly valueLabel?: string;
  readonly minLabel?: string;
  readonly maxLabel?: string;
  readonly 'aria-label'?: string;
  readonly className?: string;
  readonly style?: UiStyleSpec;
  readonly onChange?: (value: number) => void;
  readonly onValueChange?: (value: number) => void;
  readonly onChangeEnd?: (value: number) => void;
}

const unit = (v: number): number => Math.min(1, Math.max(0, v));

export function HausSlider({
  id,
  value: valueProp,
  defaultValue,
  min = 0,
  max = 100,
  step = 1,
  size: explicitSize,
  accentColor,
  disabled = false,
  label,
  valueLabel,
  minLabel,
  maxLabel,
  'aria-label': ariaLabel,
  className,
  style,
  onChange,
  onValueChange,
  onChangeEnd,
}: SliderProps): React.ReactElement {
  const ctx = useHausUi();
  const size = useControlSize(explicitSize, 'md');
  const dim = SLIDER_SIZES[size];

  const emitChange = React.useCallback(
    (next: number) => {
      onChange?.(next);
      onValueChange?.(next);
    },
    [onChange, onValueChange],
  );

  const [rawValue, setValue] = useControllable(valueProp, defaultValue ?? min, emitChange);
  const clamped = Math.max(min, Math.min(max, rawValue));
  const progress = max > min ? unit((clamped - min) / (max - min)) : 0;
  const ratioPct = progress * 100;
  const styles = useHausStyles(sliderStyles, { ratioPct, disabled, size, accentColor });

  const [trackWidth, setTrackWidth] = React.useState(0);

  const railLayerRef = React.useRef<HostMotionLayerHandle | null>(null);
  const thumbLayerRef = React.useRef<HostMotionLayerHandle | null>(null);
  const lensController = useLensController();

  const liftStateRef = React.useRef({ lift: 0, held: false });
  const liftSpringRef = React.useRef<Spring | null>(null);
  const reducedRef = React.useRef(ctx.viewport.reducedMotion);
  reducedRef.current = ctx.viewport.reducedMotion;

  const metricsRef = React.useRef({ dim, trackWidth, progress });
  metricsRef.current = { dim, trackWidth, progress };

  const computeThumbGeometry = React.useCallback(() => {
    const { dim: d, trackWidth: tw, progress: prog } = metricsRef.current;
    const cur = liftStateRef.current;
    const liftClamped = unit(cur.lift);
    const scale = 0.6 + 0.4 * Math.max(0, cur.lift);
    const w = Number((d.thumbBoxWidth * scale).toFixed(2));
    const h = Number((d.thumbBoxHeight * scale).toFixed(2));
    const top = Number(((d.height - h) * 0.5).toFixed(2));
    const hasMeasure = tw > d.thumbWidth;
    const travelPx = hasMeasure ? (tw - d.thumbWidth) * prog : 0;
    const centerX = d.thumbWidth * 0.5 + travelPx;
    const left = hasMeasure ? Number((centerX - w * 0.5).toFixed(2)) : undefined;
    return { left, top, width: w, height: h, liftClamped, scale, hasMeasure, prog };
  }, []);

  const syncCompositor = React.useCallback(() => {
    const cur = liftStateRef.current;
    const d = metricsRef.current.dim;
    const g = computeThumbGeometry();
    const railScaleY =
      (d.trackHeight + (d.magnifiedTrackHeight - d.trackHeight) * g.liftClamped) / d.trackHeight;
    railLayerRef.current?.set({ scaleY: railScaleY });
    thumbLayerRef.current?.set({
      ...(g.left !== undefined ? { left: g.left, x: 0 } : { x: -(g.width * g.prog) }),
      top: g.top,
      width: g.width,
      height: g.height,
      opacity: 1 - 0.9 * g.liftClamped,
    });
    if (lensController.isActive && g.left !== undefined) {
      lensController.update({
        left: g.left,
        top: g.top,
        width: g.width,
        height: g.height,
        opacity: g.liftClamped,
      });
    }
    if (!cur.held && lensController.isActive && cur.lift <= 0.008) {
      lensController.hide();
      railLayerRef.current?.settle?.();
    }
  }, [computeThumbGeometry, lensController]);

  const prevSliderSyncRef = React.useRef({ progress, trackWidth });
  React.useLayoutEffect(() => {
    const prev = prevSliderSyncRef.current;
    if (prev.progress === progress && prev.trackWidth === trackWidth) return;
    prevSliderSyncRef.current = { progress, trackWidth };
    syncCompositor();
  }, [progress, syncCompositor, trackWidth]);

  React.useEffect(() => {
    const spring = createSpring(
      0,
      2000,
      80,
      (amount) => {
        liftStateRef.current.lift = amount;
        syncCompositor();
      },
      () => reducedRef.current,
    );
    liftSpringRef.current = spring;
    return () => {
      liftSpringRef.current = null;
      spring.stop();
    };
  }, [syncCompositor]);

  const lensMaterial = React.useMemo(
    () =>
      createLensMaterial(ctx.theme, {
        refractionStrength: 24,
        chromaticDispersion: 0.85,
        blurRadius: 0,
      }),
    [ctx.theme],
  );

  const activeFill = accentColor ?? colorToken('controlAccent');
  const railTop = Number(((dim.height - dim.trackHeight) / 2).toFixed(2));
  const halfVisualThumb = dim.thumbWidth / 2;
  const measured = trackWidth > dim.thumbWidth;
  const travelRange = measured ? trackWidth - dim.thumbWidth : 0;
  const travelPx = travelRange * progress;
  const fillPx = measured
    ? Number(
        Math.min(
          trackWidth,
          Math.max(
            0,
            travelPx +
              Math.min(halfVisualThumb, travelPx * 4) +
              Math.max(0, halfVisualThumb - (travelRange - travelPx) * 4),
          ),
        ).toFixed(2),
      )
    : 0;
  const initGeom = computeThumbGeometry();

  return (
    <Box id={id} className={className} style={composeStyles(styles.root, style)}>
      {(label || valueLabel) && (
        <Row style={styles.header}>
          {label ? <Text style={styles.label}>{label}</Text> : <Box />}
          {valueLabel && <Text style={styles.valueLabel}>{valueLabel}</Text>}
        </Row>
      )}

      <Box
        style={composeStyles(styles.trackHost, { layout: { contain: 'layout style' } })}
        onLayout={(next) => {
          if (next.width > 0 && Math.abs(next.width - trackWidth) > 0.5) {
            setTrackWidth(next.width);
          }
        }}
      >
        <Box
          ariaHidden
          motionLayer={{ scaleY: 1 }}
          motionLayerRef={railLayerRef}
          style={{
            layout: {
              position: 'absolute',
              inset: { top: px(railTop), left: px(0), right: px(0) },
              height: px(dim.trackHeight),
              overflow: 'hidden',
            },
            material: new SolidMaterial(colorToken('sliderRail')),
            corners: corners(999, 'round'),
            pointerEvents: 'none',
          }}
        >
          <Box
            ariaHidden
            style={{
              layout: {
                width: measured ? px(fillPx) : pct(ratioPct),
                height: pct(100),
              },
              material: new SolidMaterial(activeFill),
              corners: corners(999, 'round'),
              pointerEvents: 'none',
            }}
          />
        </Box>

        <Box
          id={id ? `${id}-thumb` : undefined}
          ariaHidden
          motionLayer={{
            ...(initGeom.left !== undefined
              ? { left: initGeom.left, x: 0 }
              : { x: -(initGeom.width * progress) }),
            top: initGeom.top,
            width: initGeom.width,
            height: initGeom.height,
            opacity: 1 - 0.9 * initGeom.liftClamped,
          }}
          motionLayerRef={thumbLayerRef}
          style={{
            layout: {
              position: 'absolute',
              inset: {
                top: px(initGeom.top),
                left: measured ? px(initGeom.left ?? 0) : pct(ratioPct),
              },
            },
            material: new SolidMaterial(rgba(255, 255, 255, 1)),
            corners: corners(999, 'round'),
            ...(ctx.theme.mode === 'light'
              ? { border: { width: 0.5, style: 'solid', color: rgba(0, 0, 0, 0.08) } }
              : {}),
            shadows: THUMB_SHADOWS,
            pointerEvents: 'none',
          }}
        />

        <LensOverlay
          controller={lensController}
          enabled={measured && !ctx.viewport.reducedTransparency}
          material={lensMaterial}
          corners={corners(999, 'round')}
          shadows={THUMB_SHADOWS}
          rimRadiusPx={Math.round(dim.thumbBoxHeight / 2)}
          rimOpacity={0.94}
        />

        <RangeInput
          id={id ? `${id}-input` : undefined}
          ariaLabel={ariaLabel ?? label}
          min={min}
          max={max}
          step={step}
          value={clamped}
          disabled={disabled}
          onPressStart={() => {
            if (disabled) return;
            liftStateRef.current.held = true;
            const g = computeThumbGeometry();
            if (g.left !== undefined) {
              lensController.show({
                left: g.left,
                top: g.top,
                width: g.width,
                height: g.height,
                opacity: g.liftClamped,
              });
            }
            liftSpringRef.current?.set(1);
          }}
          onPressEnd={() => {
            liftStateRef.current.held = false;
            liftSpringRef.current?.set(0);
          }}
          onChange={setValue}
          onChangeEnd={onChangeEnd}
        />
      </Box>

      {(minLabel || maxLabel) && (
        <Row style={styles.boundsRow}>
          <Text style={styles.boundText}>{minLabel ?? ''}</Text>
          <Text style={styles.boundText}>{maxLabel ?? ''}</Text>
        </Row>
      )}
    </Box>
  );
}

export const Slider = HausSlider;
