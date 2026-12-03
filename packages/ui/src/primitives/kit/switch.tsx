/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import * as React from 'react';
import { deviceHapticEffect, type DeviceHapticAction } from '../../controls/haptics.js';
import {
  colorToken,
  corners,
  insets,
  px,
  rgba,
  type ColorValue,
  type ShadowSpec,
} from '../../ir/geometry.js';
import { SolidMaterial } from '../../ir/materials.js';
import type { UiStyleSpec } from '../../ir/node.js';
import type { HostMotionLayerHandle, HostSurfacePointerEvent } from '../../renderers/host.js';
import { resolveCapsuleThumbColor, switchStyles } from '../../styles/controls.js';
import { composeStyles } from '../../styles/sheet.js';
import {
  createLensMaterial,
  SWITCH_SIZES,
  THUMB_SHADOWS,
  type ControlSize,
} from '../../tokens/controls.js';
import { useHausStyles, useHausUi } from '../context.js';
import { Box, Pressable, Row, Stack, Text } from '../elements.js';
import { GlassRim } from '../glass-rim.js';
import { nowMs, useControlSize, useControllable } from './controllable.js';
import { LensOverlay, useLensController } from './lens-overlay.js';
import { createSpring, scheduleAfterSpringTick, type Spring } from './spring.js';

export interface SwitchProps {
  readonly deviceAction?: DeviceHapticAction;
  readonly id?: string;
  readonly checked?: boolean;
  readonly isSelected?: boolean;
  readonly defaultChecked?: boolean;
  readonly disabled?: boolean;
  readonly isDisabled?: boolean;
  readonly size?: ControlSize;
  readonly accentColor?: ColorValue;
  readonly label?: React.ReactNode;
  readonly description?: string;
  readonly 'aria-label'?: string;
  readonly className?: string;
  readonly style?: UiStyleSpec;
  readonly onChange?: (checked: boolean) => void;
  readonly onCheckedChange?: (checked: boolean) => void;
}

const unit = (value: number): number => Math.min(1, Math.max(0, value));

const SWITCH_LENS_SHADOWS: readonly ShadowSpec[] = [
  { offsetX: 0, offsetY: 2, blurRadius: 6, color: rgba(0, 0, 0, 0.14) },
];

/**
 * Symmetric magnetic edge-attraction curve for Switch drag (`[0, 1] -> [0, 1]`).
 * Tracks linearly near the center (`0.5`) and applies an increasingly strong pull
 * toward `0` or `1` the closer the pointer approaches either end of the switch.
 */
export function switchMagneticPosition(raw: number): number {
  const clamped = unit(raw);
  const s = clamped * 2 - 1;
  const u = Math.abs(s);
  if (u <= 1e-6) return 0.5;
  const weight = Math.pow(u, 1.1);
  const snapped = 1 - Math.pow(1 - u, 2.6);
  const magnetized = (1 - weight) * u + weight * snapped;
  return 0.5 + Math.sign(s) * magnetized * 0.5;
}

export function HausSwitch({
  deviceAction,
  id,
  checked: checkedProp,
  isSelected,
  defaultChecked = false,
  disabled,
  isDisabled,
  size: explicitSize,
  accentColor,
  label,
  description,
  'aria-label': ariaLabel,
  className,
  style,
  onChange,
  onCheckedChange,
}: SwitchProps): React.ReactElement {
  const ctx = useHausUi();
  const size = useControlSize(explicitSize, 'md');
  const dim = SWITCH_SIZES[size];
  const effectiveDisabled = Boolean(disabled ?? isDisabled);
  const controlledChecked = checkedProp !== undefined ? checkedProp : isSelected;

  const emitChange = React.useCallback(
    (next: boolean) => {
      onChange?.(next);
      onCheckedChange?.(next);
    },
    [onChange, onCheckedChange],
  );

  const [checked, setChecked] = useControllable(controlledChecked, defaultChecked, emitChange);
  const styles = useHausStyles(switchStyles, {
    checked,
    disabled: effectiveDisabled,
    size,
    accentColor,
  });

  const trackLayerRef = React.useRef<HostMotionLayerHandle | null>(null);
  const fillLayerRef = React.useRef<HostMotionLayerHandle | null>(null);
  const thumbLayerRef = React.useRef<HostMotionLayerHandle | null>(null);
  const lensController = useLensController();

  const initialUnit = checked ? 1 : 0;
  const valuesRef = React.useRef({ pos: initialUnit, fill: initialUnit, lift: 0 });
  const springsRef = React.useRef<{ position: Spring; color: Spring; lift: Spring } | null>(null);
  const latestRef = React.useRef({
    checked,
    setChecked,
    dim,
    disabled: effectiveDisabled,
  });
  latestRef.current = { checked, setChecked, dim, disabled: effectiveDisabled };

  const reducedRef = React.useRef(ctx.viewport.reducedMotion);
  reducedRef.current = ctx.viewport.reducedMotion;

  const gestureRef = React.useRef<{
    id: number;
    x: number;
    y: number;
    from: number;
    moved: boolean;
  } | null>(null);
  const suppressActivateUntilRef = React.useRef(0);

  const computeThumbGeometry = React.useCallback((pos: number, lift: number) => {
    const d = latestRef.current.dim;
    const liftClamped = unit(lift);
    const liftPos = Math.max(0, lift);
    const scaleX = 0.65 + 0.29 * liftPos;
    const scaleY = 0.65 + 0.39 * liftPos;
    const w = Number((d.thumbBoxWidth * scaleX).toFixed(2));
    const h = Number((d.thumbBoxHeight * scaleY).toFixed(2));
    const centerX = d.thumbLeft + d.thumbBoxWidth * 0.5 + pos * d.travel;
    const centerY = d.height * 0.5;
    const left = Number((centerX - w * 0.5).toFixed(2));
    const top = Number((centerY - h * 0.5).toFixed(2));
    const restOpacity = Number(Math.pow(unit(1 - liftClamped), 2.4).toFixed(4));
    const lensOpacity = Number(unit(Math.pow(liftClamped, 0.65)).toFixed(4));
    return { left, top, width: w, height: h, liftClamped, lensOpacity, restOpacity };
  }, []);

  const syncCompositor = React.useCallback(() => {
    const v = valuesRef.current;
    const g = computeThumbGeometry(v.pos, v.lift);
    trackLayerRef.current?.set({ opacity: 1 - 0.08 * g.liftClamped });
    fillLayerRef.current?.set({ opacity: unit(v.fill) });
    thumbLayerRef.current?.set({
      left: g.left,
      top: g.top,
      width: g.width,
      height: g.height,
      opacity: g.restOpacity,
    });
    if (lensController.isActive) {
      lensController.update({
        left: g.left,
        top: g.top,
        width: g.width,
        height: g.height,
        opacity: g.lensOpacity,
      });
    }
    if (!gestureRef.current && lensController.isActive && v.lift <= 0.008) {
      lensController.hide();
    }
  }, [computeThumbGeometry, lensController]);

  React.useLayoutEffect(() => {
    const start = latestRef.current.checked ? 1 : 0;
    valuesRef.current = { pos: start, fill: start, lift: 0 };
    const position = createSpring(
      start,
      1000,
      80,
      (value) => {
        valuesRef.current.pos = value;
        scheduleAfterSpringTick(syncCompositor);
      },
      () => reducedRef.current,
    );
    const color = createSpring(
      start,
      1000,
      80,
      (value) => {
        valuesRef.current.fill = value;
        scheduleAfterSpringTick(syncCompositor);
      },
      () => reducedRef.current,
    );
    const lift = createSpring(
      0,
      680,
      48,
      (value) => {
        valuesRef.current.lift = value;
        scheduleAfterSpringTick(syncCompositor);
      },
      () => reducedRef.current,
    );
    springsRef.current = { position, color, lift };
    return () => {
      springsRef.current = null;
      position.stop();
      color.stop();
      lift.stop();
    };
  }, [syncCompositor]);

  const mountedCheckedRef = React.useRef(checked);
  React.useLayoutEffect(() => {
    if (mountedCheckedRef.current === checked) return;
    mountedCheckedRef.current = checked;
    if (gestureRef.current) return;
    const target = checked ? 1 : 0;
    if (!springsRef.current) {
      valuesRef.current.pos = target;
      valuesRef.current.fill = target;
      syncCompositor();
      return;
    }
    springsRef.current.position.set(target);
    springsRef.current.color.set(target);
  }, [checked, syncCompositor]);

  const settle = React.useCallback(
    (next?: boolean, event?: HostSurfacePointerEvent) => {
      const activeGesture = gestureRef.current;
      gestureRef.current = null;
      if (activeGesture && event?.hasPointerCapture()) {
        event.releasePointerCapture();
      }
      springsRef.current?.lift.tune(340, 36);
      springsRef.current?.lift.set(0);
      const current = latestRef.current.checked;
      if (next === undefined || next === current) {
        const target = current ? 1 : 0;
        springsRef.current?.position.set(target);
        springsRef.current?.color.set(target);
        return;
      }
      if (deviceAction) {
        ctx.haptics?.perform(deviceHapticEffect(deviceAction), 'pointer');
      }
      latestRef.current.setChecked(next);
      const nextTarget = next ? 1 : 0;
      springsRef.current?.position.set(nextTarget);
      springsRef.current?.color.set(nextTarget);
    },
    [ctx.haptics, deviceAction],
  );

  const onPointerDownEvent = React.useCallback(
    (event: HostSurfacePointerEvent) => {
      if (latestRef.current.disabled || event.button !== 0 || gestureRef.current) return;
      gestureRef.current = {
        id: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        from: latestRef.current.checked ? 1 : 0,
        moved: false,
      };
      const g = computeThumbGeometry(valuesRef.current.pos, valuesRef.current.lift);
      lensController.show({
        left: g.left,
        top: g.top,
        width: g.width,
        height: g.height,
        opacity: g.lensOpacity,
      });
      springsRef.current?.lift.tune(680, 48);
      springsRef.current?.lift.set(1);
    },
    [computeThumbGeometry, lensController],
  );

  const onPointerMoveEvent = React.useCallback((event: HostSurfacePointerEvent) => {
    const g = gestureRef.current;
    if (!g || event.pointerId !== g.id) return;
    const dx = event.clientX - g.x;
    const dy = event.clientY - g.y;
    if (!g.moved && Math.abs(dx) < 3 && Math.abs(dy) < 6) return;
    if (!g.moved) {
      g.moved = true;
      event.setPointerCapture();
    }
    const raw = g.from + dx / latestRef.current.dim.travel;
    const magnetized = switchMagneticPosition(raw);
    const overshoot = raw < 0 ? raw : raw > 1 ? raw - 1 : 0;
    springsRef.current?.position.set(magnetized + overshoot / 22);
    springsRef.current?.color.set(magnetized);
  }, []);

  const onPointerUpEvent = React.useCallback(
    (event: HostSurfacePointerEvent) => {
      const g = gestureRef.current;
      if (!g || event.pointerId !== g.id) return;
      suppressActivateUntilRef.current = nowMs() + 280;
      const raw = g.from + (event.clientX - g.x) / latestRef.current.dim.travel;
      const next = g.moved ? raw > 0.5 : !latestRef.current.checked;
      settle(next, event);
    },
    [settle],
  );

  const onPointerCancel = React.useCallback(() => {
    if (!gestureRef.current) return;
    suppressActivateUntilRef.current = nowMs() + 280;
    settle();
  }, [settle]);

  const lensMaterial = React.useMemo(
    () =>
      createLensMaterial(ctx.theme, {
        refractionStrength: 0,
        chromaticDispersion: 1.1,
        magnification: 0.86,
        bevelWidth: 6,
        saturation: 1.05,
        tintOpacity: 0,
        blurRadius: 0,
      }),
    [ctx.theme],
  );

  const activeFill = accentColor ?? colorToken('switchOn');
  const thumbColor = checked
    ? resolveCapsuleThumbColor(accentColor, ctx.theme)
    : rgba(255, 255, 255, ctx.theme.mode === 'dark' ? 0.94 : 1);
  const curV = valuesRef.current;
  const initGeom = computeThumbGeometry(curV.pos, curV.lift);

  const control = (
    <Box
      className={label || description ? undefined : className}
      dataKind="switch-host"
      style={composeStyles(
        {
          layout: {
            position: 'relative',
            display: 'inline-flex',
            width: px(dim.width),
            height: px(dim.height),
            flexShrink: 0,
            overflow: 'visible',
          },
          opacity: effectiveDisabled ? 0.35 : 1,
          selectNone: true,
        },
        style,
      )}
      onPointerDownEvent={effectiveDisabled ? undefined : onPointerDownEvent}
      onPointerMoveEvent={effectiveDisabled ? undefined : onPointerMoveEvent}
      onPointerUpEvent={effectiveDisabled ? undefined : onPointerUpEvent}
      onPointerCancel={effectiveDisabled ? undefined : onPointerCancel}
    >
      <Pressable
        deviceAction={deviceAction}
        id={id}
        role="switch"
        ariaChecked={checked}
        ariaLabel={ariaLabel ?? (typeof label === 'string' ? label : undefined)}
        disabled={effectiveDisabled}
        dataKind="switch"
        style={{
          layout: {
            position: 'relative',
            display: 'inline-flex',
            width: px(dim.width),
            height: px(dim.height),
            padding: insets(0),
            overflow: 'visible',
          },
          material: new SolidMaterial(rgba(0, 0, 0, 0)),
          corners: corners(999, 'round'),
          border: { width: 0, style: 'none', color: rgba(0, 0, 0, 0) },
          cursor: effectiveDisabled ? 'default' : 'pointer',
          states: {
            focus: {
              shadows: [
                {
                  offsetX: 0,
                  offsetY: 0,
                  blurRadius: 0,
                  spreadRadius: 2,
                  color: colorToken('focusRing'),
                },
              ],
            },
          },
        }}
        onActivate={() => {
          if (effectiveDisabled || nowMs() < suppressActivateUntilRef.current) return;
          if (gestureRef.current?.moved) return;
          suppressActivateUntilRef.current = nowMs() + 280;
          settle(!checked);
        }}
      >
        <Box
          ariaHidden
          motionLayer={{ opacity: 1 - 0.08 * initGeom.liftClamped }}
          motionLayerRef={trackLayerRef}
          style={{
            layout: {
              position: 'absolute',
              inset: insets(0),
              overflow: 'hidden',
            },
            material: new SolidMaterial(colorToken('switchTrack')),
            corners: corners(999, 'round'),
            pointerEvents: 'none',
          }}
        >
          <Box
            ariaHidden
            motionLayer={{ opacity: unit(curV.fill) }}
            motionLayerRef={fillLayerRef}
            style={{
              layout: { position: 'absolute', inset: insets(0) },
              material: new SolidMaterial(activeFill),
              corners: corners(999, 'round'),
              pointerEvents: 'none',
            }}
          />
          <GlassRim preset="pill" radiusPx={999} continuous={false} opacity={0.48} />
        </Box>

        <Box
          id={id ? `${id}-thumb` : undefined}
          ariaHidden
          motionLayer={{
            left: initGeom.left,
            top: initGeom.top,
            width: initGeom.width,
            height: initGeom.height,
            opacity: initGeom.restOpacity,
          }}
          motionLayerRef={thumbLayerRef}
          style={{
            layout: {
              position: 'absolute',
              inset: { top: px(0), left: px(0) },
            },
            material: new SolidMaterial(thumbColor),
            corners: corners(999, 'round'),
            shadows: THUMB_SHADOWS,
            pointerEvents: 'none',
          }}
        />

        <LensOverlay
          controller={lensController}
          enabled={!ctx.viewport.reducedTransparency}
          material={lensMaterial}
          corners={corners(999, 'round')}
          shadows={SWITCH_LENS_SHADOWS}
          outlineColor={ctx.theme.mode === 'dark' ? rgba(0, 0, 0, 0.38) : rgba(0, 0, 0, 0.14)}
          rimRadiusPx={Math.round(dim.thumbBoxHeight / 2)}
          rimOpacity={0.9}
        />
      </Pressable>
    </Box>
  );

  if (!label && !description) return control;

  return (
    <Row className={className} style={styles.wrapper} gapPx={10}>
      {control}
      <Stack gapPx={2}>
        {label && <Text style={styles.label}>{label}</Text>}
        {description && <Text style={styles.description}>{description}</Text>}
      </Stack>
    </Row>
  );
}

export const Switch = HausSwitch;
