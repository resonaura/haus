/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import * as React from 'react';
import { colorToken, corners, insets, pct, px, transparentColor } from '../../ir/geometry.js';
import { SolidMaterial } from '../../ir/materials.js';
import type { UiStyleSpec } from '../../ir/node.js';
import { composeStyles } from '../../styles/sheet.js';
import {
  CONTROL_SIZES,
  createGlassSurfaceMaterial,
  type ControlSize,
} from '../../tokens/controls.js';
import { useHausUi } from '../context.js';
import { Box, Pressable, SelectInput, Text, VectorGraphic } from '../elements.js';
import { GlassRim } from '../glass-rim.js';
import { GlassWithinContext, useControlSize, useControllable } from './controllable.js';
import { useInteractivePress } from './press.js';

export interface StepperProps {
  readonly id?: string;
  readonly value?: number;
  readonly defaultValue?: number;
  readonly min?: number;
  readonly max?: number;
  readonly step?: number;
  readonly disabled?: boolean;
  readonly size?: ControlSize;
  readonly 'aria-label'?: string;
  readonly className?: string;
  readonly style?: UiStyleSpec;
  readonly onChange?: (value: number) => void;
  readonly onValueChange?: (value: number) => void;
}

const MINUS_PATH = [{ d: 'M3.5 8h9' }] as const;
const PLUS_PATH = [{ d: 'M3.5 8h9M8 3.5v9' }] as const;

export function Stepper({
  id,
  value: controlled,
  defaultValue = 0,
  min = -Infinity,
  max = Infinity,
  step = 1,
  disabled = false,
  size: explicitSize,
  'aria-label': ariaLabel,
  className,
  style,
  onChange,
  onValueChange,
}: StepperProps): React.ReactElement {
  const ctx = useHausUi();
  const within = React.useContext(GlassWithinContext);
  const size = useControlSize(explicitSize, 'md');
  const dim = CONTROL_SIZES[size];
  const emit = React.useCallback(
    (next: number) => {
      onChange?.(next);
      onValueChange?.(next);
    },
    [onChange, onValueChange],
  );
  const [value, setValue] = useControllable(controlled, defaultValue, emit);
  const places = (String(step).split('.')[1] ?? '').length;

  const stepBy = React.useCallback(
    (dir: 1 | -1) => {
      const next = Math.min(max, Math.max(min, Number((value + dir * step).toFixed(places))));
      if (next !== value) {
        ctx.haptics?.perform('detent');
        setValue(next);
      }
    },
    [ctx.haptics, max, min, places, setValue, step, value],
  );

  const stepRef = React.useRef(stepBy);
  stepRef.current = stepBy;
  const holdTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const repeatTimerRef = React.useRef<ReturnType<typeof setInterval> | null>(null);

  const releaseHold = React.useCallback(() => {
    if (holdTimerRef.current !== null) {
      clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }
    if (repeatTimerRef.current !== null) {
      clearInterval(repeatTimerRef.current);
      repeatTimerRef.current = null;
    }
  }, []);

  React.useEffect(() => releaseHold, [releaseHold]);

  const startHold = (dir: 1 | -1) => {
    releaseHold();
    holdTimerRef.current = setTimeout(() => {
      repeatTimerRef.current = setInterval(() => stepRef.current(dir), 100);
    }, 450);
  };

  const press = useInteractivePress({
    active: !disabled,
    disabled,
    reducedMotion: ctx.viewport.reducedMotion,
  });

  const renderHalf = (
    dir: 1 | -1,
    labelText: string,
    paths: typeof MINUS_PATH | typeof PLUS_PATH,
  ) => {
    const spent = dir < 0 ? value <= min : value >= max;
    return (
      <Pressable
        id={id ? `${id}-${dir < 0 ? 'dec' : 'inc'}` : undefined}
        ariaLabel={labelText}
        disabled={disabled || spent}
        onPointerLeave={releaseHold}
        onActivate={() => {
          releaseHold();
          if (!disabled && !spent) stepBy(dir);
        }}
        style={{
          layout: {
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            width: px(dim.height + 8),
            height: px(dim.height),
            padding: insets(0),
          },
          material: new SolidMaterial(transparentColor),
          border: { width: 0, style: 'none', color: transparentColor },
          typography: { color: colorToken('textPrimary') },
          opacity: spent ? 0.35 : 1,
          cursor: disabled || spent ? 'default' : 'pointer',
          states:
            disabled || spent
              ? undefined
              : {
                  hover: { material: new SolidMaterial(colorToken('glassWithin')) },
                  pressed: { material: new SolidMaterial(colorToken('glassWithinActive')) },
                },
        }}
      >
        <Box
          ariaHidden
          onPointerDown={() => {
            if (!disabled && !spent) startHold(dir);
          }}
          style={{ layout: { display: 'flex', alignItems: 'center', justifyContent: 'center' } }}
        >
          <VectorGraphic
            viewWidth={16}
            viewHeight={16}
            width={15}
            height={15}
            stroke="currentColor"
            strokeWidth={1.75}
            strokeLinecap="round"
            paths={paths}
            ariaHidden
          />
        </Box>
      </Pressable>
    );
  };

  return (
    <Box
      id={id}
      role="group"
      ariaLabel={ariaLabel}
      className={className}
      dataKind="stepper"
      motionLayer={press.motionLayer}
      motionLayerRef={press.motionLayerRef}
      onLayout={press.onLayout}
      onPointerDownEvent={press.onPointerDownEvent}
      onPointerMoveEvent={press.onPointerMoveEvent}
      onPointerUpEvent={(ev) => {
        releaseHold();
        press.onPointerUpEvent?.(ev);
      }}
      onPointerCancel={() => {
        releaseHold();
        press.onPointerCancel?.();
      }}
      style={composeStyles(
        {
          layout: {
            position: 'relative',
            display: 'inline-flex',
            direction: 'row',
            alignItems: 'center',
            height: px(dim.height),
            overflow: 'hidden',
          },
          material: createGlassSurfaceMaterial(ctx.theme, {
            variant: within ? 'within' : 'field',
            rimPreset: 'none',
            reducedTransparency: ctx.viewport.reducedTransparency,
          }),
          corners: corners(999, 'round'),
          border: { width: 0.5, style: 'solid', color: colorToken('materialEdge') },
          opacity: disabled ? 0.35 : 1,
          selectNone: true,
        },
        style,
      )}
    >
      {renderHalf(-1, 'Decrease', MINUS_PATH)}
      <Box
        ariaHidden
        style={{
          layout: { width: px(1), height: px(Math.round(dim.height * 0.5)) },
          material: new SolidMaterial(colorToken('separator')),
          pointerEvents: 'none',
        }}
      />
      {renderHalf(1, 'Increase', PLUS_PATH)}
      <Text
        semantic="output"
        ariaLive="polite"
        style={{
          layout: { position: 'absolute', width: px(1), height: px(1), overflow: 'hidden' },
          opacity: 0,
          pointerEvents: 'none',
        }}
      >
        {String(value)}
      </Text>
      {!ctx.viewport.reducedTransparency && (
        <GlassRim preset="pill" radiusPx={Math.round(dim.height / 2)} opacity={0.55} />
      )}
    </Box>
  );
}

export const HausStepper = Stepper;

export interface SelectFieldItem<T extends string = string> {
  readonly value: T;
  readonly label: string;
  readonly disabled?: boolean;
}

export interface SelectFieldProps<T extends string = string> {
  readonly id?: string;
  readonly items: readonly SelectFieldItem<T>[];
  readonly value?: T;
  readonly defaultValue?: T;
  readonly disabled?: boolean;
  readonly required?: boolean;
  readonly size?: ControlSize;
  readonly 'aria-label'?: string;
  readonly className?: string;
  readonly style?: UiStyleSpec;
  readonly onChange?: (value: T) => void;
  readonly onValueChange?: (value: T) => void;
}

const CHEVRONS_UP_DOWN = [{ d: 'm5 6.5 3-3 3 3M5 9.5l3 3 3-3' }] as const;

export function Select<T extends string = string>({
  id,
  items,
  value: controlled,
  defaultValue,
  disabled = false,
  required,
  size: explicitSize,
  'aria-label': ariaLabel,
  className,
  style,
  onChange,
  onValueChange,
}: SelectFieldProps<T>): React.ReactElement {
  const ctx = useHausUi();
  const within = React.useContext(GlassWithinContext);
  const size = useControlSize(explicitSize, 'md');
  const dim = CONTROL_SIZES[size];
  const fallback = (defaultValue ?? items[0]?.value ?? '') as T;
  const emit = React.useCallback(
    (next: T) => {
      onChange?.(next);
      onValueChange?.(next);
    },
    [onChange, onValueChange],
  );
  const [value, setValue] = useControllable<T>(controlled, fallback, emit);

  return (
    <Box
      className={className}
      dataKind="select-field"
      style={composeStyles(
        {
          layout: {
            position: 'relative',
            display: 'inline-flex',
            direction: 'row',
            alignItems: 'center',
            height: px(dim.height),
            overflow: 'hidden',
          },
          material: createGlassSurfaceMaterial(ctx.theme, {
            variant: within ? 'within' : 'field',
            rimPreset: 'none',
            reducedTransparency: ctx.viewport.reducedTransparency,
          }),
          corners: corners(999, 'round'),
          border: { width: 0.5, style: 'solid', color: colorToken('materialEdge') },
          opacity: disabled ? 0.38 : 1,
        },
        style,
      )}
    >
      <SelectInput
        id={id}
        value={value}
        options={items}
        disabled={disabled}
        required={required}
        ariaLabel={ariaLabel}
        onChange={(next) => setValue(next as T)}
        style={{
          layout: { height: pct(100), padding: insets(0, dim.padX + 18, 0, dim.padX) },
          material: new SolidMaterial(transparentColor),
          border: { width: 0, style: 'none', color: transparentColor },
          typography: { size: dim.fontSize, weight: 500, color: colorToken('textPrimary') },
        }}
      />
      <Box
        ariaHidden
        style={{
          layout: {
            position: 'absolute',
            inset: { right: px(10) },
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
          },
          typography: { color: colorToken('textMuted') },
          pointerEvents: 'none',
        }}
      >
        <VectorGraphic
          viewWidth={16}
          viewHeight={16}
          width={14}
          height={14}
          stroke="currentColor"
          strokeWidth={1.6}
          strokeLinecap="round"
          strokeLinejoin="round"
          paths={CHEVRONS_UP_DOWN}
          ariaHidden
        />
      </Box>
      {!ctx.viewport.reducedTransparency && (
        <GlassRim preset="pill" radiusPx={Math.round(dim.height / 2)} opacity={0.55} />
      )}
    </Box>
  );
}

export interface ProgressProps {
  readonly id?: string;
  readonly value?: number;
  readonly max?: number;
  readonly 'aria-label'?: string;
  readonly className?: string;
  readonly style?: UiStyleSpec;
}

export function Progress({
  id,
  value,
  max = 1,
  'aria-label': ariaLabel,
  className,
  style,
}: ProgressProps): React.ReactElement {
  const { viewport } = useHausUi();
  const done = value == null ? undefined : Math.min(1, Math.max(0, max > 0 ? value / max : 0));

  return (
    <Box
      id={id}
      role="progressbar"
      ariaLabel={ariaLabel}
      ariaValueMin={0}
      ariaValueMax={max}
      ariaValueNow={value == null ? undefined : Math.min(max, Math.max(0, value))}
      className={className}
      dataKind="progress"
      style={composeStyles(
        {
          layout: { position: 'relative', width: pct(100), height: px(6), overflow: 'hidden' },
          material: new SolidMaterial(colorToken('sliderRail')),
          corners: corners(999, 'round'),
        },
        style,
      )}
    >
      {done !== undefined ? (
        <Box
          ariaHidden
          style={{
            layout: { width: pct(Number((done * 100).toFixed(2))), height: pct(100) },
            material: new SolidMaterial(colorToken('controlAccent')),
            corners: corners(999, 'round'),
            transitionMs: 180,
          }}
        />
      ) : (
        <Box
          ariaHidden
          style={{
            layout: { width: pct(38), height: pct(100) },
            material: new SolidMaterial(colorToken('controlAccent')),
            corners: corners(999, 'round'),
          }}
          motion={
            viewport.reducedMotion
              ? undefined
              : {
                  animate: { x: [-40, 180, -40] },
                  durationMs: 1350,
                  repeat: 'Infinity',
                  ease: 'easeInOut',
                }
          }
        />
      )}
    </Box>
  );
}
