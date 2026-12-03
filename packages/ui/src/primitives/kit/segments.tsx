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
  pct,
  px,
  rgba,
  transparentColor,
} from '../../ir/geometry.js';
import { type PersistentBarGlassConfig } from '../../ir/liquid-glass-shader.js';
import { GradientMaterial, SolidMaterial } from '../../ir/materials.js';
import type { UiStyleSpec } from '../../ir/node.js';
import { composeStyles } from '../../styles/sheet.js';
import {
  CONTROL_SIZES,
  createGlassSurfaceMaterial,
  createLensMaterial,
  createPersistentBarBackdropMaterial,
  type ControlSize,
} from '../../tokens/controls.js';
import { useHausUi } from '../context.js';
import { Box, HausLink, Pressable, Stack, Text } from '../elements.js';
import { GlassRim } from '../glass-rim.js';
import { GlassWithinContext, useControlSize, useControllable } from './controllable.js';
import { LensOverlay } from './lens-overlay.js';
import { useSlidingLensRail, type LensRailSlot } from './lens-rail.js';

export interface SegmentChoiceItem<T extends string = string> {
  readonly value: T;
  readonly label: React.ReactNode;
  readonly icon?: React.ReactNode;
  readonly href?: string;
  readonly testId?: string;
  readonly disabled?: boolean;
}

export interface SegmentsEngineProps<T extends string = string> {
  readonly id?: string;
  readonly kind: 'segmented' | 'tab-bar';
  readonly items: readonly SegmentChoiceItem<T>[];
  readonly value?: T | null;
  readonly defaultValue?: T | null;
  readonly size?: ControlSize;
  /** Enables a theme- and blur-aware frosted glass backdrop beneath segmented controls. */
  readonly backdropBlur?: boolean;
  /** Optional Liquid Glass / blur settings override (defaults to `HausUiProvider.liquidGlass`). */
  readonly liquidGlass?: PersistentBarGlassConfig;
  readonly 'aria-label'?: string;
  readonly className?: string;
  readonly style?: UiStyleSpec;
  readonly onValueChange?: (value: T) => void;
}

export function SegmentsEngine<T extends string = string>({
  id,
  kind,
  items,
  value: valueProp,
  defaultValue = null,
  size: explicitSize,
  backdropBlur = false,
  liquidGlass,
  'aria-label': ariaLabel,
  className,
  style,
  onValueChange,
}: SegmentsEngineProps<T>): React.ReactElement {
  const ctx = useHausUi();
  const within = React.useContext(GlassWithinContext);
  const segmented = kind === 'segmented';
  const size = useControlSize(explicitSize, 'md');
  const controlDim = CONTROL_SIZES[size];
  const hasIcons = !segmented && items.some((item) => item.icon !== undefined);
  const isNavigation =
    !segmented && items.length > 0 && items.every((item) => item.href !== undefined);

  const tabInset = segmented ? 0 : 4;
  const thumbInset = segmented ? 2 : 0;
  const itemHeight = segmented ? controlDim.height : hasIcons ? 52 : 32;
  const barHeight = itemHeight + tabInset * 2;
  const pillHeight = itemHeight - thumbInset * 2;
  const defaultSlotWidth = segmented ? 84 : hasIcons ? 72 : 84;

  const [selectedValue, setSelectedValue] = useControllable<T | null, T>(
    valueProp,
    defaultValue,
    onValueChange,
  );
  const selectedIndex = items.findIndex((item) => item.value === selectedValue);

  const [barWidth, setBarWidth] = React.useState(0);
  const [itemWidths, setItemWidths] = React.useState<Readonly<Record<number, number>>>({});
  const allMeasured = items.length > 0 && items.every((_, idx) => (itemWidths[idx] ?? 0) > 0);

  const slots = React.useMemo<readonly LensRailSlot[]>(() => {
    const count = Math.max(1, items.length);
    if (allMeasured) {
      let cursor = 0;
      return items.map((_, idx) => {
        const w = itemWidths[idx] ?? defaultSlotWidth;
        const slot = { left: cursor, width: w };
        cursor += w;
        return slot;
      });
    }
    const innerWidth = barWidth > tabInset * 2 ? barWidth - tabInset * 2 : count * defaultSlotWidth;
    const uniform = innerWidth / count;
    return items.map((_, idx) => ({ left: idx * uniform, width: uniform }));
  }, [allMeasured, barWidth, defaultSlotWidth, itemWidths, items, tabInset]);

  const commitIndex = React.useCallback(
    (index: number): number | false => {
      const target = items[index];
      if (!target || target.disabled) return false;
      setSelectedValue(target.value);
      return index;
    },
    [items, setSelectedValue],
  );

  const baseOffset = tabInset + thumbInset;
  const rail = useSlidingLensRail({
    slots,
    measured: barWidth > 0 || allMeasured,
    selectedIndex,
    pillHeight,
    thumbInset,
    padLeft: tabInset,
    baseLeft: baseOffset,
    baseTop: baseOffset,
    growX: segmented ? 24 : hasIcons ? 24 : 27,
    growY: segmented ? 16 : hasIcons ? 16 : 20,
    reducedMotion: ctx.viewport.reducedMotion,
    isDisabledAt: (idx) => Boolean(items[idx]?.disabled),
    onCommit: commitIndex,
  });

  const lensMaterial = React.useMemo(
    () =>
      createLensMaterial(ctx.theme, {
        refractionStrength: segmented ? 22 : 24,
        chromaticDispersion: segmented ? 0.75 : 1.1,
        magnification: segmented ? 1.06 : 1.07,
        blurRadius: 0,
      }),
    [ctx.theme, segmented],
  );
  const lensShadows = React.useMemo(
    () => [{ offsetX: 0, offsetY: 6, blurRadius: 12, color: colorToken('glassLensDrop', 0.8) }],
    [],
  );
  const resolvedLiquidGlass = liquidGlass ?? ctx.liquidGlass;
  const hasCustomMaterial = style?.material !== undefined;
  const backdropGlassMaterial = React.useMemo(
    () =>
      segmented && backdropBlur && !hasCustomMaterial
        ? createPersistentBarBackdropMaterial(ctx.theme, resolvedLiquidGlass)
        : undefined,
    [backdropBlur, ctx.theme, hasCustomMaterial, resolvedLiquidGlass, segmented],
  );

  return (
    <Box
      id={id}
      semantic={isNavigation ? 'nav' : 'box'}
      role={segmented ? 'radiogroup' : isNavigation ? undefined : 'tablist'}
      ariaLabel={ariaLabel}
      className={className}
      dataKind={segmented ? 'segmented' : 'tab-bar'}
      dataAttrs={hasCustomMaterial ? { 'data-haus-segment-backdrop': 'glass' } : undefined}
      style={composeStyles(
        {
          layout: {
            position: 'relative',
            display: 'inline-flex',
            direction: 'row',
            alignItems: 'center',
            height: px(barHeight),
            padding: insets(tabInset),
            contain: 'layout style',
          },
          corners: corners(999, 'round'),
          selectNone: true,
        },
        style,
      )}
      onLayout={(next) => {
        if (next.width > 0 && Math.abs(next.width - barWidth) > 0.5) setBarWidth(next.width);
      }}
      onPointerDownEvent={rail.onPointerDownEvent}
      onPointerMoveEvent={rail.onPointerMoveEvent}
      onPointerUpEvent={rail.onPointerUpEvent}
      onPointerCancel={rail.onPointerCancel}
    >
      {backdropGlassMaterial && (
        <Box
          ariaHidden
          dataAttrs={{ 'data-haus-segment-backdrop': 'glass' }}
          style={{
            layout: { position: 'absolute', inset: insets(0), overflow: 'hidden' },
            material: backdropGlassMaterial,
            corners: corners(999, 'round'),
            pointerEvents: 'none',
          }}
        />
      )}
      <Box
        ariaHidden
        style={{
          layout: { position: 'absolute', inset: insets(0), overflow: 'hidden' },
          material: segmented
            ? backdropGlassMaterial || hasCustomMaterial
              ? new SolidMaterial(transparentColor)
              : ctx.theme.mode === 'dark'
                ? new GradientMaterial(
                    [
                      { offset: 0, color: mixColor(transparentColor, colorToken('ink'), 0.11) },
                      { offset: 1, color: mixColor(transparentColor, colorToken('ink'), 0.055) },
                    ],
                    155,
                    'linear',
                  )
                : new SolidMaterial(colorToken(within ? 'glassWithin' : 'segmentTrack'))
            : createGlassSurfaceMaterial(ctx.theme, {
                variant: within ? 'within' : 'field',
                rimPreset: 'none',
                reducedTransparency: ctx.viewport.reducedTransparency,
              }),
          corners: corners(999, 'round'),
          ...(segmented
            ? backdropGlassMaterial || hasCustomMaterial || ctx.theme.mode !== 'dark'
              ? {}
              : {
                  shadows: [{ offsetX: 0, offsetY: 1, blurRadius: 4, color: rgba(0, 0, 0, 0.12) }],
                }
            : {
                border: { width: 1, style: 'solid', color: colorToken('materialEdge') },
                shadows: [
                  {
                    offsetX: 0,
                    offsetY: 1,
                    blurRadius: 3,
                    color: rgba(0, 0, 0, ctx.theme.mode === 'dark' ? 0.2 : 0.06),
                  },
                ],
              }),
          pointerEvents: 'none',
        }}
      >
        {(segmented
          ? ctx.theme.mode === 'dark' && !backdropGlassMaterial && !hasCustomMaterial
          : true) && (
          <GlassRim
            preset="pill"
            radiusPx={999}
            continuous={false}
            opacity={segmented ? 0.68 : 0.55}
          />
        )}
      </Box>

      {rail.shown && (
        <Box
          ariaHidden
          motionLayer={rail.initialPillLayer}
          motionLayerRef={rail.pillLayerRef}
          style={{
            layout: {
              position: 'absolute',
              inset: { top: px(0), left: px(0) },
            },
            material: segmented
              ? new SolidMaterial(colorToken('segmentThumb'))
              : new GradientMaterial(
                  [
                    {
                      offset: 0,
                      color: mixColor(
                        transparentColor,
                        colorToken('ink'),
                        ctx.theme.mode === 'dark' ? 0.11 : 0.12,
                      ),
                    },
                    {
                      offset: 1,
                      color: mixColor(
                        transparentColor,
                        colorToken('ink'),
                        ctx.theme.mode === 'dark' ? 0.055 : 0.06,
                      ),
                    },
                  ],
                  155,
                  'linear',
                ),
            ...(ctx.viewport.reducedTransparency
              ? { border: { width: 1, style: 'solid', color: colorToken('materialEdge') } }
              : {}),
            corners: corners(999, 'round'),
            shadows: [{ offsetX: 0, offsetY: 1, blurRadius: 4, color: rgba(0, 0, 0, 0.12) }],
            pointerEvents: 'none',
          }}
        >
          {!segmented && (
            <GlassRim preset="pill" radiusPx={999} continuous={false} opacity={0.68} />
          )}
        </Box>
      )}

      {items.map((item, index) => {
        const selected = index === selectedIndex;
        const itemId = item.testId ?? (id ? `${id}-${item.value}` : undefined);
        const textColor = segmented
          ? colorToken('segmentLabel')
          : hasIcons
            ? selected
              ? colorToken('controlAccent')
              : colorToken('textPrimary')
            : selected
              ? colorToken('textPrimary')
              : colorToken('textMuted');

        const faceContent = item.icon ? (
          <Stack
            gapPx={1}
            align="center"
            justify="center"
            style={{ pointerEvents: 'none', typography: { color: textColor } }}
          >
            <Box
              ariaHidden
              style={{
                layout: {
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  width: px(24),
                  height: px(24),
                },
                typography: { color: textColor },
              }}
            >
              {item.icon}
            </Box>
            <Text
              size={10}
              weight={500}
              style={{ typography: { size: 10, weight: 500, lineHeight: 1.1, color: textColor } }}
            >
              {item.label}
            </Text>
          </Stack>
        ) : typeof item.label === 'string' || typeof item.label === 'number' ? (
          <Text
            size={segmented ? controlDim.fontSize : 14}
            weight={selected ? 600 : 500}
            style={{
              typography: {
                size: segmented ? controlDim.fontSize : 14,
                weight: selected ? 600 : 500,
                lineHeight: 1.15,
                whiteSpace: 'nowrap',
                color: textColor,
              },
              pointerEvents: 'none',
            }}
          >
            {item.label}
          </Text>
        ) : (
          <Box
            style={{
              layout: {
                display: 'inline-flex',
                direction: 'row',
                alignItems: 'center',
                gap: px(6),
              },
              typography: { color: textColor },
              pointerEvents: 'none',
            }}
          >
            {item.label}
          </Box>
        );

        const itemStyle: UiStyleSpec = {
          layout: {
            position: 'relative',
            zIndex: 1,
            display: 'inline-flex',
            direction: hasIcons ? 'column' : 'row',
            alignItems: 'center',
            justifyContent: 'center',
            width: pct(100),
            minWidth: px(segmented ? 64 : hasIcons ? 72 : 76),
            height: px(itemHeight),
            padding: insets(0, segmented ? controlDim.padX : 16),
            flexGrow: 1,
          },
          material: new SolidMaterial(rgba(0, 0, 0, 0)),
          corners: corners(999, 'round'),
          border: { width: 0, style: 'none', color: rgba(0, 0, 0, 0) },
          typography: { color: textColor },
          opacity: item.disabled ? 0.38 : 1,
          cursor: item.disabled ? 'default' : 'pointer',
          selectNone: true,
        };

        return (
          <Box
            key={item.value}
            style={{ layout: { display: 'inline-flex', flexGrow: 1, zIndex: 1 } }}
            onLayout={(sz) => {
              if (sz.width > 0 && Math.abs((itemWidths[index] ?? 0) - sz.width) > 0.5) {
                setItemWidths((prev) => ({ ...prev, [index]: sz.width }));
              }
            }}
          >
            {item.href !== undefined ? (
              <HausLink
                id={itemId}
                href={item.href}
                style={itemStyle}
                onPress={() => {
                  rail.activateSlot(index);
                }}
              >
                {faceContent}
              </HausLink>
            ) : (
              <Pressable
                id={itemId}
                role={segmented ? 'radio' : 'tab'}
                ariaChecked={segmented ? selected : undefined}
                ariaSelected={segmented ? undefined : selected}
                ariaPressed={segmented ? selected : undefined}
                selected={selected}
                disabled={item.disabled}
                tabIndex={selected || (selectedIndex < 0 && index === 0) ? 0 : -1}
                dataKind={segmented ? 'segmented-option' : 'tab'}
                style={itemStyle}
                onKeyDown={(ev) => rail.handleKeyDown(index, ev)}
                onActivate={() => {
                  if (!item.disabled) rail.activateSlot(index);
                }}
              >
                {faceContent}
              </Pressable>
            )}
          </Box>
        );
      })}

      <LensOverlay
        controller={rail.lensController}
        enabled={rail.shown && !ctx.viewport.reducedTransparency}
        material={lensMaterial}
        corners={corners(999, 'round')}
        shadows={lensShadows}
        rimRadiusPx={Math.round((pillHeight + (segmented ? 16 : hasIcons ? 16 : 20)) / 2)}
        rimOpacity={0.92}
      />
    </Box>
  );
}

export {
  SegmentedControl,
  type SegmentedControlItem,
  type SegmentedControlProps,
} from './segmented.js';
