/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import * as React from 'react';
import {
  colorToken,
  corners,
  insets,
  mixColor,
  px,
  rgba,
  transparentColor,
  type ColorValue,
} from '../../ir/geometry.js';
import { SolidMaterial } from '../../ir/materials.js';
import type { UiStyleSpec } from '../../ir/node.js';
import { resolveCapsuleThumbColor } from '../../styles/controls.js';
import { composeStyles } from '../../styles/sheet.js';
import {
  CONTROL_SIZES,
  createGlassSurfaceMaterial,
  createPersistentBarBackdropMaterial,
  parseColorInput,
  type ControlSize,
} from '../../tokens/controls.js';
import { useHausUi } from '../context.js';
import { Box, Pressable, Text } from '../elements.js';
import { GlassRim } from '../glass-rim.js';
import { HausSpinner } from '../spinner.js';
import { GlassWithinContext, useControlSize } from './controllable.js';
import { useInteractivePress } from './press.js';
import { createSpring } from './spring.js';

export interface ButtonProps {
  readonly id?: string;
  /** Leading glyph; when `children` is omitted, renders a circular icon-only button. */
  readonly icon?: React.ReactNode;
  readonly variant?: 'glass' | 'filled' | 'plain';
  readonly backdropBlur?: boolean;
  readonly destructive?: boolean;
  readonly tint?: string | ColorValue;
  readonly loading?: boolean;
  readonly disabled?: boolean;
  readonly size?: ControlSize;
  readonly type?: 'button' | 'submit' | 'reset';
  readonly form?: string;
  readonly title?: string;
  readonly 'aria-label'?: string;
  readonly 'aria-pressed'?: boolean;
  readonly 'aria-expanded'?: boolean;
  readonly 'aria-controls'?: string;
  readonly 'aria-haspopup'?: 'menu' | 'listbox' | 'tree' | 'grid' | 'dialog' | boolean;
  readonly className?: string;
  readonly style?: UiStyleSpec;
  readonly onClick?: () => void;
  readonly onPress?: () => void;
  readonly children?: React.ReactNode;
}

/**
 * Interactive Liquid Glass or accent-filled capsule button with spring-morphing
 * loading spinner, pointer radial sheen, and elastic drag pull.
 */
export function Button({
  id,
  icon,
  variant = 'glass',
  backdropBlur = false,
  destructive = false,
  tint,
  loading = false,
  disabled = false,
  size: explicitSize,
  type = 'button',
  form,
  title,
  'aria-label': ariaLabel,
  'aria-pressed': ariaPressed,
  'aria-expanded': ariaExpanded,
  'aria-controls': ariaControls,
  'aria-haspopup': ariaHasPopup,
  className,
  style,
  onClick,
  onPress,
  children,
}: ButtonProps): React.ReactElement {
  const ctx = useHausUi();
  const within = React.useContext(GlassWithinContext);
  const resolvedSize = useControlSize(explicitSize, 'lg');
  const dim = CONTROL_SIZES[resolvedSize];
  const slides = icon == null && children != null;
  const iconOnly = icon != null && children == null;

  const [spinMode, setSpinMode] = React.useState<'in' | 'out' | null>(loading ? 'in' : null);
  const [spinAmount, setSpinAmount] = React.useState(loading ? 1 : 0);

  if (loading && spinMode !== 'in') setSpinMode('in');
  else if (!loading && spinMode === 'in') setSpinMode(slides ? 'out' : null);

  const reducedRef = React.useRef(ctx.viewport.reducedMotion);
  reducedRef.current = ctx.viewport.reducedMotion;

  React.useEffect(() => {
    if (!spinMode) {
      setSpinAmount(0);
      return undefined;
    }
    const target = spinMode === 'in' ? 1 : 0;
    const spring = createSpring(
      spinMode === 'in' ? 0 : 1,
      600,
      46,
      (val) => {
        const clamped = Math.max(0, Math.min(1, val));
        setSpinAmount(Number(clamped.toFixed(3)));
        if (spinMode === 'out' && clamped <= 0.02) {
          setSpinMode((cur) => (cur === 'out' ? null : cur));
        }
      },
      () => reducedRef.current,
    );
    spring.set(target);
    return () => spring.stop();
  }, [spinMode]);

  const press = useInteractivePress({
    active: !disabled && !loading,
    disabled: disabled || loading,
    reducedMotion: ctx.viewport.reducedMotion,
  });

  const resolvedTint =
    tint !== undefined
      ? parseColorInput(tint, ctx.theme.color('controlAccent'))
      : destructive
        ? colorToken('critical')
        : undefined;

  const filledLook = variant === 'filled' || destructive;
  const fillBase: ColorValue =
    variant === 'filled'
      ? (resolvedTint ?? colorToken('controlAccent'))
      : destructive
        ? mixColor(transparentColor, resolvedTint ?? colorToken('critical'), 0.86)
        : colorToken('glassField');

  const labelColor: ColorValue = destructive
    ? rgba(255, 255, 255, 1)
    : variant === 'filled'
      ? resolveCapsuleThumbColor(resolvedTint, ctx.theme)
      : (resolvedTint ?? colorToken('textPrimary'));

  const surfaceMaterial = React.useMemo(
    () =>
      variant === 'plain'
        ? new SolidMaterial(transparentColor)
        : filledLook
          ? new SolidMaterial(fillBase)
          : backdropBlur
            ? createPersistentBarBackdropMaterial(ctx.theme, ctx.liquidGlass)
            : createGlassSurfaceMaterial(ctx.theme, {
                variant: within ? 'within' : 'field',
                rimPreset: 'none',
                reducedTransparency: ctx.viewport.reducedTransparency,
              }),
    [
      backdropBlur,
      ctx.liquidGlass,
      ctx.theme,
      ctx.viewport.reducedTransparency,
      fillBase,
      filledLook,
      variant,
      within,
    ],
  );

  const leadingNode = spinMode ? (
    <Box
      ariaHidden
      style={{
        layout: {
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          ...(slides ? { margin: insets(0, Math.round((spinAmount - 1) * 20), 0, 0) } : {}),
        },
        opacity: spinAmount,
        transform: { scale: Number((0.5 + 0.5 * spinAmount).toFixed(3)) },
        pointerEvents: 'none',
      }}
    >
      <HausSpinner size="sm" color={labelColor} />
    </Box>
  ) : icon ? (
    <Box
      ariaHidden
      style={{
        layout: {
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          width: px(20),
          height: px(20),
          flexShrink: 0,
        },
        typography: { color: labelColor },
        pointerEvents: 'none',
      }}
    >
      {icon}
    </Box>
  ) : null;

  return (
    <Box
      motionLayer={press.motionLayer}
      motionLayerRef={press.motionLayerRef}
      style={{ layout: { display: 'inline-flex', position: 'relative', flexShrink: 0 } }}
      onLayout={press.onLayout}
      onPointerDownEvent={press.onPointerDownEvent}
      onPointerMoveEvent={press.onPointerMoveEvent}
      onPointerUpEvent={press.onPointerUpEvent}
      onPointerCancel={press.onPointerCancel}
    >
      <Pressable
        id={id}
        type={type}
        form={form}
        title={title}
        ariaLabel={ariaLabel}
        ariaPressed={ariaPressed}
        ariaExpanded={ariaExpanded}
        ariaControls={ariaControls}
        ariaHasPopup={ariaHasPopup}
        ariaBusy={loading || undefined}
        disabled={disabled}
        className={className}
        dataKind="button"
        dataVariant={variant}
        onKeyDown={press.onKeyDown}
        onBlur={press.onBlur}
        onActivate={() => {
          if (loading || disabled) return;
          onClick?.();
          onPress?.();
        }}
        style={composeStyles(
          {
            layout: {
              position: 'relative',
              display: 'inline-flex',
              direction: 'row',
              alignItems: 'center',
              justifyContent: 'center',
              gap: px(8),
              height: px(dim.height),
              minHeight: px(dim.height),
              flexShrink: 0,
              ...(iconOnly
                ? { width: px(dim.height), padding: insets(0) }
                : { padding: insets(0, dim.padX, 0, icon != null ? dim.padX - 4 : dim.padX) }),
              overflow: 'hidden',
            },
            material: surfaceMaterial,
            corners: corners(999, 'round'),
            border: {
              width: variant === 'plain' ? 0 : 0.5,
              style: 'solid',
              color: colorToken('materialEdge'),
            },
            typography: {
              fontFamily: 'sans',
              size: dim.fontSize,
              weight: 500,
              lineHeight: 1.2,
              whiteSpace: 'nowrap',
              color: labelColor,
            },
            opacity: disabled ? 0.35 : 1,
            cursor: disabled || loading ? 'default' : 'pointer',
            selectNone: true,
            states:
              disabled || loading
                ? undefined
                : {
                    hover:
                      variant === 'plain'
                        ? { material: new SolidMaterial(colorToken('glassWithin')) }
                        : filledLook
                          ? {
                              material: new SolidMaterial(
                                mixColor(fillBase, rgba(255, 255, 255, 1), 0.12),
                              ),
                            }
                          : {
                              material: createGlassSurfaceMaterial(ctx.theme, {
                                variant: within ? 'within' : 'field',
                                active: true,
                                rimPreset: 'none',
                                reducedTransparency: ctx.viewport.reducedTransparency,
                              }),
                            },
                    pressed: filledLook
                      ? {
                          material: new SolidMaterial(mixColor(fillBase, rgba(0, 0, 0, 1), 0.15)),
                        }
                      : undefined,
                    focus: {
                      border: { width: 2, style: 'solid', color: colorToken('focusRing') },
                    },
                  },
          },
          style,
        )}
      >
        {leadingNode}
        {typeof children === 'string' || typeof children === 'number' ? (
          <Text
            style={{
              typography: {
                size: dim.fontSize,
                weight: 500,
                lineHeight: 1.2,
                whiteSpace: 'nowrap',
                color: labelColor,
              },
              pointerEvents: 'none',
            }}
          >
            {children}
          </Text>
        ) : (
          children
        )}
        {variant !== 'plain' && !ctx.viewport.reducedTransparency && (
          <GlassRim
            preset="pill"
            radiusPx={Math.round(dim.height / 2)}
            opacity={filledLook ? 0.35 : 0.6}
          />
        )}
      </Pressable>
    </Box>
  );
}
