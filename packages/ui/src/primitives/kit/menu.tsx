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
import type {
  HostKeyEvent,
  HostMotionLayerHandle,
  HostSurfacePointerEvent,
} from '../../renderers/host.js';
import { composeStyles } from '../../styles/sheet.js';
import { createGlassSurfaceMaterial } from '../../tokens/controls.js';
import { useHausUi } from '../context.js';
import { Box, Divider, Pressable, Text, VectorGraphic } from '../elements.js';
import { HausPopover } from '../feedback.js';
import { GlassRim } from '../glass-rim.js';
import { Button } from './button.js';
import { nowMs, useControllable } from './controllable.js';
import { createSpring } from './spring.js';

export interface MenuActionItem {
  readonly type?: 'item';
  readonly label: React.ReactNode;
  readonly icon?: React.ReactNode;
  readonly destructive?: boolean;
  readonly disabled?: boolean;
  readonly onSelect?: () => void;
}

export interface MenuSeparatorItem {
  readonly type: 'separator';
}

export interface MenuLabelItem {
  readonly type: 'label';
  readonly label: React.ReactNode;
}

export type MenuEntry = MenuActionItem | MenuSeparatorItem | MenuLabelItem | 'separator';

const isActionEntry = (entry: MenuEntry | undefined): entry is MenuActionItem =>
  entry !== undefined &&
  entry !== 'separator' &&
  entry.type !== 'separator' &&
  entry.type !== 'label';

const ELLIPSIS_CIRCLES = [
  { cx: 3, cy: 8, r: 1.4, fill: 'currentColor' },
  { cx: 8, cy: 8, r: 1.4, fill: 'currentColor' },
  { cx: 13, cy: 8, r: 1.4, fill: 'currentColor' },
] as const;

const pullResistance = (delta: number): number =>
  Math.sign(delta) * 7 * (1 - Math.exp((-Math.abs(delta) * 0.12) / 7));

export function MenuCardRows({
  items,
  ariaLabel,
  onChoose,
  onClose,
}: {
  readonly items: readonly MenuEntry[];
  readonly ariaLabel: string;
  readonly onChoose: (item: MenuActionItem) => void;
  readonly onClose: () => void;
}): React.ReactElement {
  const hasIcons = items.some((it) => isActionEntry(it) && it.icon != null);
  const [activeIndex, setActiveIndex] = React.useState<number>(-1);
  const pullLayerRef = React.useRef<HostMotionLayerHandle | null>(null);
  const dragRef = React.useRef<{ id: number; x: number; y: number } | null>(null);
  const typedRef = React.useRef({ buf: '', at: -Infinity });

  const enabledIndices = React.useMemo(() => {
    const out: number[] = [];
    items.forEach((it, i) => {
      if (isActionEntry(it) && !it.disabled) out.push(i);
    });
    return out;
  }, [items]);

  const handleKeyDown = (event: HostKeyEvent) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      onClose();
      return;
    }
    if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
      event.preventDefault();
      if (enabledIndices.length === 0) return;
      if (event.key === 'Home') setActiveIndex(enabledIndices[0]!);
      else if (event.key === 'End') setActiveIndex(enabledIndices[enabledIndices.length - 1]!);
      else {
        const pos = enabledIndices.indexOf(activeIndex);
        const dir = event.key === 'ArrowDown' ? 1 : -1;
        const nextPos =
          pos < 0
            ? dir > 0
              ? 0
              : enabledIndices.length - 1
            : (pos + dir + enabledIndices.length) % enabledIndices.length;
        setActiveIndex(enabledIndices[nextPos]!);
      }
      return;
    }
    if (event.key === 'Enter' && activeIndex >= 0) {
      const target = items[activeIndex];
      if (isActionEntry(target) && !target.disabled) {
        event.preventDefault();
        onChoose(target);
      }
      return;
    }
    if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
      const now = nowMs();
      if (now - typedRef.current.at > 1000) typedRef.current.buf = '';
      if (event.key === ' ' && !typedRef.current.buf) return;
      typedRef.current.buf += event.key.toLowerCase();
      typedRef.current.at = now;
      const sought = typedRef.current.buf;
      const match = enabledIndices.find((idx) => {
        const entry = items[idx];
        return (
          isActionEntry(entry) &&
          typeof entry.label === 'string' &&
          entry.label.toLowerCase().startsWith(sought)
        );
      });
      if (match !== undefined) setActiveIndex(match);
    }
  };

  return (
    <Box
      role="menu"
      ariaLabel={ariaLabel}
      tabIndex={0}
      motionLayer={{ x: 0, y: 0, scale: 1 }}
      motionLayerRef={pullLayerRef}
      onKeyDown={handleKeyDown}
      onPointerDownEvent={(ev: HostSurfacePointerEvent) => {
        if (ev.button !== 0) return;
        dragRef.current = { id: ev.pointerId, x: ev.clientX, y: ev.clientY };
        pullLayerRef.current?.set({ scale: 1.02 });
      }}
      onPointerMoveEvent={(ev: HostSurfacePointerEvent) => {
        const g = dragRef.current;
        if (!g || ev.pointerId !== g.id) return;
        pullLayerRef.current?.set({
          x: Number(pullResistance(ev.clientX - g.x).toFixed(2)),
          y: Number(pullResistance(ev.clientY - g.y).toFixed(2)),
          scale: 1.02,
        });
      }}
      onPointerUpEvent={() => {
        dragRef.current = null;
        pullLayerRef.current?.set({ x: 0, y: 0, scale: 1 });
        pullLayerRef.current?.settle?.();
      }}
      onPointerCancel={() => {
        dragRef.current = null;
        pullLayerRef.current?.set({ x: 0, y: 0, scale: 1 });
        pullLayerRef.current?.settle?.();
      }}
      style={{
        layout: {
          position: 'relative',
          display: 'flex',
          direction: 'column',
          minWidth: px(200),
          padding: insets(6),
        },
        selectNone: true,
      }}
    >
      {items.map((item, idx) => {
        if (item === 'separator' || item.type === 'separator') {
          return (
            <Divider
              key={`sep-${idx}`}
              style={{
                layout: { margin: insets(6, 10) },
                material: new SolidMaterial(colorToken('separator')),
              }}
            />
          );
        }
        if (item.type === 'label') {
          return (
            <Box key={`lbl-${idx}`} style={{ layout: { padding: insets(6, 12, 4, 12) } }}>
              <Text size={11} weight={600} tone="muted">
                {item.label}
              </Text>
            </Box>
          );
        }
        const highlighted = activeIndex === idx;
        return (
          <Pressable
            key={`item-${idx}`}
            role="menuitem"
            disabled={item.disabled}
            onPointerEnter={() => {
              if (!item.disabled) setActiveIndex(idx);
            }}
            onPointerLeave={() => {
              if (activeIndex === idx) setActiveIndex(-1);
            }}
            onActivate={() => {
              if (!item.disabled) onChoose(item);
            }}
            style={{
              layout: {
                display: 'flex',
                direction: 'row',
                alignItems: 'center',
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
              typography: {
                size: 14,
                weight: 500,
                color: item.destructive ? colorToken('critical') : colorToken('textPrimary'),
              },
              opacity: item.disabled ? 0.38 : 1,
              cursor: item.disabled ? 'default' : 'pointer',
              transitionMs: 90,
            }}
          >
            {hasIcons && (
              <Box
                ariaHidden
                style={{
                  layout: {
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    width: px(20),
                    height: px(20),
                    flexShrink: 0,
                  },
                }}
              >
                {item.icon}
              </Box>
            )}
            {typeof item.label === 'string' || typeof item.label === 'number' ? (
              <Text
                size={14}
                weight={500}
                tone={item.destructive ? 'critical' : 'primary'}
                style={{ pointerEvents: 'none' }}
              >
                {item.label}
              </Text>
            ) : (
              item.label
            )}
          </Pressable>
        );
      })}
    </Box>
  );
}

export interface ActionMenuProps {
  readonly id?: string;
  readonly items: readonly MenuEntry[];
  readonly 'aria-label'?: string;
  readonly icon?: React.ReactNode;
  readonly trigger?: React.ReactNode;
  readonly open?: boolean;
  readonly defaultOpen?: boolean;
  readonly align?: 'start' | 'end';
  readonly className?: string;
  readonly style?: UiStyleSpec;
  readonly onOpenChange?: (open: boolean) => void;
}

export function ActionMenu({
  id,
  items,
  'aria-label': ariaLabel = 'Actions',
  icon,
  trigger,
  open: controlled,
  defaultOpen = false,
  align = 'end',
  className,
  style,
  onOpenChange,
}: ActionMenuProps): React.ReactElement {
  const ctx = useHausUi();
  const [open, setOpen] = useControllable(controlled, defaultOpen, onOpenChange);
  const [morph, setMorph] = React.useState(0);
  const reducedRef = React.useRef(ctx.viewport.reducedMotion);
  reducedRef.current = ctx.viewport.reducedMotion;

  React.useEffect(() => {
    if (!open) {
      setMorph(0);
      return undefined;
    }
    const spring = createSpring(
      0,
      600,
      46,
      (v) => setMorph(Number(Math.max(0, Math.min(1, v)).toFixed(3))),
      () => reducedRef.current,
    );
    spring.set(1);
    return () => spring.stop();
  }, [open]);

  const defaultIcon = (
    <VectorGraphic
      viewWidth={16}
      viewHeight={16}
      width={16}
      height={16}
      circles={ELLIPSIS_CIRCLES}
      ariaHidden
    />
  );

  return (
    <HausPopover
      id={id}
      open={open}
      placement="bottom"
      align={align}
      onOpenChange={setOpen}
      className={className}
      trigger={
        trigger ?? (
          <Button
            icon={icon ?? defaultIcon}
            aria-label={ariaLabel}
            aria-haspopup="menu"
            aria-expanded={open}
            onClick={() => setOpen(!open)}
          />
        )
      }
      style={composeStyles(
        {
          layout: { padding: insets(0), overflow: 'hidden' },
          material: createGlassSurfaceMaterial(ctx.theme, {
            variant: 'menu',
            rimPreset: 'none',
            reducedTransparency: ctx.viewport.reducedTransparency,
          }),
          corners: corners(20, 'superellipse', 1.4),
          border: { width: 0.5, style: 'solid', color: colorToken('materialEdge') },
          shadows: [{ offsetX: 0, offsetY: 12, blurRadius: 40, color: colorToken('shadow') }],
          opacity: morph,
          transform: { scale: Number((0.78 + 0.22 * morph).toFixed(3)) },
        },
        style,
      )}
    >
      <Box style={{ layout: { position: 'relative' } }}>
        <MenuCardRows
          items={items}
          ariaLabel={ariaLabel}
          onClose={() => setOpen(false)}
          onChoose={(item) => {
            setOpen(false);
            item.onSelect?.();
          }}
        />
        {!ctx.viewport.reducedTransparency && (
          <GlassRim preset="panel" radiusPx={20} opacity={0.68} />
        )}
      </Box>
    </HausPopover>
  );
}

export const HausActionMenu = ActionMenu;
