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
  pct,
  px,
  rgba,
  transparentColor,
} from '../../../ir/geometry.js';
import { SolidMaterial } from '../../../ir/materials.js';
import type { HostKeyEvent } from '../../../renderers/host.js';
import type { UiStyleSpec } from '../../../ir/node.js';
import {
  resolvePersistentBarGlass,
  type PersistentBarGlassConfig,
} from '../../../ir/liquid-glass-shader.js';
import {
  DEFAULT_SCROLL_SHADOW_SIZE_PX,
  DEFAULT_SCROLL_SHADOW_TRANSITION_MS,
} from '../../../renderers/scroll-shadow.js';
import { createControlGlassMaterial } from '../../../tokens/controls.js';
import { useHausUi } from '../../context.js';
import { Box, Pressable, ScrollView, Text, VectorGraphic } from '../../elements.js';
import { HausPopover } from '../../feedback.js';
import { GlassRim } from '../../glass-rim.js';
import { createSpring } from '../spring.js';

const CHECK_MARK = [{ d: 'm3.5 8.5 3 3 6-7' }] as const;
const PICKER_RADIUS_PX = 20;
const PICKER_MIN_BLUR_PX = 12;
const DEFAULT_MENU_MAX_HEIGHT_PX = 280;

/**
 * Drives symmetric enter and exit spring presence for floating picker menus so closing
 * animates smoothly back toward the anchor before unmounting.
 */
export function usePopoverSpringPresence(
  open: boolean,
  reducedMotion: boolean,
): { readonly shown: boolean; readonly progress: number } {
  const [present, setPresent] = React.useState(open);
  const shown = open || present;
  const [progress, setProgress] = React.useState(open ? 1 : 0);
  const progressRef = React.useRef(progress);
  const reducedRef = React.useRef(reducedMotion);
  reducedRef.current = reducedMotion;

  React.useEffect(() => {
    if (open) setPresent(true);
    if (!open && progressRef.current === 0) {
      setPresent(false);
      return;
    }
    const leaving = !open;
    const spring = createSpring(
      progressRef.current,
      leaving ? 900 : 1080,
      leaving ? 60 : 66,
      (value) => {
        const clamped = Math.max(0, Math.min(1, value));
        progressRef.current = clamped;
        setProgress(Number(clamped.toFixed(3)));
        if (leaving && clamped <= 0.02) {
          progressRef.current = 0;
          setProgress(0);
          setPresent(false);
        }
      },
      () => reducedRef.current,
    );
    spring.set(leaving ? 0 : 1, false, !leaving && progressRef.current === 0 ? 6 : undefined);
    return () => spring.stop();
  }, [open, reducedMotion]);

  return { shown, progress };
}

export interface PickerPopoverProps {
  readonly multiple?: boolean;
  readonly align?: 'start' | 'center' | 'end';
  readonly role?: 'listbox' | 'dialog';
  readonly paddingPx?: number;
  readonly baseId: string;
  readonly open: boolean;
  readonly shown: boolean;
  readonly progress: number;
  readonly minWidth: number;
  readonly maxHeight?: number;
  readonly ariaLabel?: string;
  readonly anchorStyle?: UiStyleSpec;
  readonly trigger: React.ReactNode;
  readonly scrollRef?: React.Ref<unknown>;
  readonly onOpenChange: (open: boolean) => void;
  readonly children: React.ReactNode;
}

/**
 * Shared floating picker surface with adaptive top/bottom placement, `<Button variant="glass">`
 * Liquid Glass optics, smooth enter/exit spring motion, and gradient-masked `ScrollView`.
 */
export function PickerPopover({
  baseId,
  multiple,
  align = 'start',
  role = 'listbox',
  paddingPx = 6,
  open,
  shown,
  progress,
  minWidth,
  maxHeight = DEFAULT_MENU_MAX_HEIGHT_PX,
  ariaLabel,
  anchorStyle,
  trigger,
  scrollRef,
  onOpenChange,
  children,
}: PickerPopoverProps): React.ReactElement {
  const ctx = useHausUi();
  const [resolvedPlacement, setResolvedPlacement] = React.useState<
    'top' | 'bottom' | 'left' | 'right'
  >('bottom');
  const isAbove = resolvedPlacement === 'top';

  React.useEffect(() => {
    if (!shown) setResolvedPlacement('bottom');
  }, [shown]);

  const isDark = ctx.theme.mode === 'dark';
  const glassMaterial = React.useMemo(() => {
    const resolvedGlass = resolvePersistentBarGlass(ctx.liquidGlass, isDark);
    const popoverSettings: PersistentBarGlassConfig | undefined =
      resolvedGlass.blurRadius < PICKER_MIN_BLUR_PX
        ? { ...(ctx.liquidGlass ?? { enabled: true }), blurPx: PICKER_MIN_BLUR_PX }
        : ctx.liquidGlass;
    return createControlGlassMaterial(
      ctx.theme,
      popoverSettings,
      ctx.viewport.reducedTransparency,
      0.84,
      isDark ? rgba(26, 26, 26, 1) : rgba(255, 255, 255, 1),
    );
  }, [ctx.liquidGlass, ctx.theme, ctx.viewport.reducedTransparency, isDark]);

  return (
    <HausPopover
      id={`${baseId}-popover`}
      open={shown}
      closing={!open && shown}
      placement="bottom"
      placementStrategy="more-space"
      align={align}
      onResolvedPlacementChange={setResolvedPlacement}
      onOpenChange={onOpenChange}
      anchorStyle={anchorStyle}
      trigger={trigger}
      style={{
        layout: {
          width:
            role === 'dialog'
              ? px(Math.max(0, Math.min(minWidth, ctx.viewport.width - 24)))
              : undefined,
          minWidth: px(Math.max(0, Math.min(minWidth, ctx.viewport.width - 24))),
          maxWidth: px(Math.max(0, ctx.viewport.width - 24)),
          padding: insets(0),
          overflow: 'hidden',
        },
        material: glassMaterial,
        corners: corners(PICKER_RADIUS_PX, 'superellipse', 1.4),
        border: { width: 0.5, style: 'solid', color: colorToken('materialEdge') },
        // Explicitly clear `popoverStyles.surface.shadows` so neither DOM nor GPUI paints a
        // drop-shadow quad behind the glass surface, matching `<Button variant="glass">`.
        shadows: [],
        opacity: progress,
        transform: {
          scale: Number((0.9 + 0.1 * progress).toFixed(3)),
          translateY: Number(((1 - progress) * (isAbove ? 6 : -6)).toFixed(2)),
          originX: 0.5,
          originY: isAbove ? 1 : 0,
        },
        pointerEvents: !open ? 'none' : undefined,
      }}
    >
      <Box
        style={{
          layout: { position: 'relative', width: pct(100), overflow: 'hidden' },
          corners: corners(PICKER_RADIUS_PX, 'superellipse', 1.4),
        }}
      >
        <ScrollView
          orientation="vertical"
          shadowSizePx={DEFAULT_SCROLL_SHADOW_SIZE_PX}
          transitionMs={DEFAULT_SCROLL_SHADOW_TRANSITION_MS}
          hideScrollBar
          scrollRef={scrollRef}
          style={{
            layout: {
              width: pct(100),
              maxHeight: px(Math.min(maxHeight, ctx.viewport.height - 100)),
            },
          }}
        >
          <Box
            id={`${baseId}-listbox`}
            role={role}
            ariaLabel={ariaLabel}
            ariaMultiSelectable={role === 'listbox' && multiple ? true : undefined}
            style={{ layout: { padding: insets(paddingPx) } }}
          >
            {children}
          </Box>
        </ScrollView>
        {!ctx.viewport.reducedTransparency && (
          <GlassRim preset="control" radiusPx={PICKER_RADIUS_PX} opacity={0.14} />
        )}
      </Box>
    </HausPopover>
  );
}

export interface PickerOptionRowProps {
  readonly id: string;
  readonly label: string;
  readonly selected: boolean;
  readonly highlighted: boolean;
  readonly disabled?: boolean;
  readonly tabIndex?: number;
  readonly pressableRef?: React.Ref<unknown>;
  readonly onPointerEnter: () => void;
  readonly onActivate: () => void;
  readonly onKeyDown?: (event: HostKeyEvent) => void;
}

/** Shared option row rendered inside `Combobox` and `Select` picker menus. */
export function PickerOptionRow({
  id,
  label,
  selected,
  highlighted,
  disabled,
  tabIndex,
  pressableRef,
  onPointerEnter,
  onActivate,
  onKeyDown,
}: PickerOptionRowProps): React.ReactElement {
  return (
    <Pressable
      id={id}
      role="option"
      tabIndex={tabIndex}
      ariaSelected={selected}
      disabled={disabled}
      pressableRef={pressableRef}
      onPointerEnter={onPointerEnter}
      onActivate={onActivate}
      onKeyDown={onKeyDown}
      style={{
        layout: {
          display: 'flex',
          direction: 'row',
          alignItems: 'center',
          justifyContent: 'between',
          gap: px(10),
          width: pct(100),
          minHeight: px(32),
          padding: insets(6, 12),
        },
        material: new SolidMaterial(
          highlighted ? colorToken('selectionHighlight') : transparentColor,
        ),
        corners: corners(14, 'superellipse', 1.4),
        border: { width: 0, style: 'none', color: transparentColor },
        opacity: disabled ? 0.38 : 1,
        cursor: disabled ? 'default' : 'pointer',
      }}
    >
      <Text
        size={13.5}
        weight={selected ? 600 : 500}
        tone="primary"
        style={{
          layout: { flexGrow: 1, flexShrink: 1, minWidth: px(0) },
          typography: { align: 'left' },
          pointerEvents: 'none',
        }}
      >
        {label}
      </Text>
      {selected && (
        <Box ariaHidden style={{ layout: { flexShrink: 0 }, pointerEvents: 'none' }}>
          <VectorGraphic
            viewWidth={16}
            viewHeight={16}
            width={15}
            height={15}
            stroke="currentColor"
            strokeWidth={1.75}
            strokeLinecap="round"
            strokeLinejoin="round"
            paths={CHECK_MARK}
            ariaHidden
          />
        </Box>
      )}
    </Pressable>
  );
}

/** Kit popup with the same optics, presence and masked scrolling as Select. */
export function Popover(props: Omit<PickerPopoverProps, 'shown' | 'progress' | 'role'>) {
  const { viewport } = useHausUi();
  const presence = usePopoverSpringPresence(props.open, viewport.reducedMotion);
  return <PickerPopover {...props} {...presence} role="dialog" />;
}
