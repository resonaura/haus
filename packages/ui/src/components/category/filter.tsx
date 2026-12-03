/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { memo, type ReactNode, type Ref } from 'react';
import type { DeviceCategory } from '../../categories/index.js';
import {
  colorToken,
  corners,
  insets,
  mixColor,
  pct,
  px,
  rgba,
  transparentColor,
  type CornerRadius,
} from '../../ir/geometry.js';
import {
  glassMaterialControls,
  LIQUID_GLASS_RECIPES,
  type LiquidGlassRecipeName,
} from '../../ir/liquid-glass-shader.js';
import { GradientMaterial, SolidMaterial } from '../../ir/materials.js';
import { useHausUi } from '../../primitives/context.js';
import { Box, Pressable, Text } from '../../primitives/elements.js';
import { GlassRim } from '../../primitives/glass-rim.js';
import { ScrollView } from '../../primitives/media.js';
import { resolveColorToCss } from '../../renderers/contract.js';
import type { HostKeyEvent, HostSurfaceTokens } from '../../renderers/host.js';
import { SCROLL_SHADOW_PRESETS } from '../../renderers/scroll-shadow.js';
import { UiIcon } from '../icon.js';
import { DEVICE_ICONS, type UiIconName } from '../icons.js';

export interface HomeCategoryDockItem {
  readonly id: string;
  readonly name: string;
  readonly summary: string;
  readonly icon?: ReactNode;
}

export interface HomeCategoryDockGlass {
  readonly enabled: boolean;
  readonly recipe?: LiquidGlassRecipeName;
  readonly sliderMode?: number;
  readonly blurPx?: number;
  readonly refractionStrength?: number;
  readonly edgeWidth?: number;
  readonly ior?: number;
  readonly dispersion?: number;
  readonly saturation?: number;
  readonly specularDial?: number;
  readonly edgeHighlight?: number;
  readonly darkenedEdge?: number;
}

export interface ResolvedPersistentBarGlass {
  readonly blurRadius: number;
  readonly progressiveBlurRadius: number;
  readonly refractionStrength: number;
  readonly chromaticDispersion: number;
  readonly bevelWidth?: number;
  readonly ior?: number;
  readonly saturation: number;
  readonly specularDial?: number;
  readonly edgeHighlight?: number;
  readonly darkenedEdge?: number;
  readonly tintOpacity: number;
}

export function resolvePersistentBarGlass(
  liquidGlass: HomeCategoryDockGlass | undefined,
  dark: boolean,
): ResolvedPersistentBarGlass {
  const recipe = LIQUID_GLASS_RECIPES[liquidGlass?.recipe ?? 'dock'] ?? LIQUID_GLASS_RECIPES.dock;
  let blurRadius = 16;
  let amount = 0.5;
  if (liquidGlass?.blurPx !== undefined) {
    blurRadius = Math.max(0, Math.min(64, liquidGlass.blurPx));
    amount = Math.max(0, Math.min(1, blurRadius / 64));
  } else if (liquidGlass?.sliderMode !== undefined) {
    amount = Math.max(0, Math.min(1, liquidGlass.sliderMode));
    const raw = glassMaterialControls(recipe, amount).blurRadius;
    blurRadius =
      amount <= 0.001
        ? 0
        : amount < 0.15
          ? Number((raw * (amount / 0.15)).toFixed(2))
          : Number(raw.toFixed(2));
  }

  const progressiveBlurRadius = 18;

  const hasExplicitBlur =
    liquidGlass?.sliderMode !== undefined || liquidGlass?.blurPx !== undefined;
  const minOp = dark ? 0.34 : 0.28;
  const maxOp = dark ? 0.62 : 0.56;
  const tintOpacity = hasExplicitBlur
    ? Number((minOp + (maxOp - minOp) * Math.pow(amount, 0.85)).toFixed(3))
    : dark
      ? 0.56
      : 0.5;

  return {
    blurRadius,
    progressiveBlurRadius,
    refractionStrength: liquidGlass?.refractionStrength ?? 0.85,
    chromaticDispersion: liquidGlass?.dispersion ?? 0.025,
    bevelWidth: liquidGlass?.edgeWidth,
    ior: liquidGlass?.ior,
    saturation: liquidGlass?.saturation ?? 1.25,
    specularDial: liquidGlass?.specularDial,
    edgeHighlight: liquidGlass?.edgeHighlight,
    darkenedEdge: liquidGlass?.darkenedEdge,
    tintOpacity,
  };
}

export interface HomeCategoryDockProps {
  readonly categories: readonly HomeCategoryDockItem[];
  readonly selected: string | null;
  readonly onSelect: (id: string | null) => void;
  readonly bleedX?: number;
  readonly stickyTopPx?: number;
  readonly railScrollId?: string;
  readonly liquidGlass?: HomeCategoryDockGlass;
  readonly dockRef?: Ref<unknown>;
  readonly dockSurfaceTokens?: HostSurfaceTokens;
  readonly filterOverlay?: ReactNode;
}

export function categoryIconName(id: string): UiIconName {
  if (id === 'servers') return 'server';
  if (id in DEVICE_ICONS) return DEVICE_ICONS[id as DeviceCategory];
  return 'layout-grid';
}

export function areCategoryDockPropsEqual(
  prev: HomeCategoryDockProps,
  next: HomeCategoryDockProps,
): boolean {
  if (
    prev.selected !== next.selected ||
    prev.bleedX !== next.bleedX ||
    prev.stickyTopPx !== next.stickyTopPx ||
    prev.railScrollId !== next.railScrollId ||
    prev.dockRef !== next.dockRef ||
    prev.dockSurfaceTokens !== next.dockSurfaceTokens ||
    prev.filterOverlay !== next.filterOverlay ||
    prev.liquidGlass?.enabled !== next.liquidGlass?.enabled ||
    prev.liquidGlass?.recipe !== next.liquidGlass?.recipe ||
    prev.liquidGlass?.sliderMode !== next.liquidGlass?.sliderMode ||
    prev.liquidGlass?.blurPx !== next.liquidGlass?.blurPx ||
    prev.liquidGlass?.refractionStrength !== next.liquidGlass?.refractionStrength ||
    prev.liquidGlass?.edgeWidth !== next.liquidGlass?.edgeWidth ||
    prev.liquidGlass?.ior !== next.liquidGlass?.ior ||
    prev.liquidGlass?.dispersion !== next.liquidGlass?.dispersion ||
    prev.liquidGlass?.saturation !== next.liquidGlass?.saturation ||
    prev.liquidGlass?.specularDial !== next.liquidGlass?.specularDial ||
    prev.liquidGlass?.edgeHighlight !== next.liquidGlass?.edgeHighlight ||
    prev.liquidGlass?.darkenedEdge !== next.liquidGlass?.darkenedEdge ||
    prev.categories.length !== next.categories.length
  ) {
    return false;
  }
  for (let i = 0; i < prev.categories.length; i++) {
    const a = prev.categories[i]!;
    const b = next.categories[i]!;
    if (a.id !== b.id || a.name !== b.name || a.summary !== b.summary || a.icon !== b.icon) {
      return false;
    }
  }
  return true;
}

export const CATEGORY_PILL_CORNERS = corners(26, 'superellipse', 1.4);

export function categoryLensCorners(compact: boolean): CornerRadius {
  return corners(compact ? 34 : 36, 'superellipse', 1.4);
}

export function categoryLensRimRadius(compact: boolean): number {
  return compact ? 33 : 35;
}

export function buildCategoryActivePillMaterial(dark: boolean): GradientMaterial {
  return new GradientMaterial(
    [
      { offset: 0, color: mixColor(transparentColor, colorToken('ink'), dark ? 0.08 : 0.12) },
      { offset: 1, color: mixColor(transparentColor, colorToken('ink'), dark ? 0.04 : 0.06) },
    ],
    155,
    'linear',
  );
}

export const CategoryFilter = memo(function CategoryFilter({
  id,
  name,
  summary,
  icon,
  iconName,
  selected,
  pillManaged = false,
  suppressHover = false,
  slotIndex,
  onSelect,
  onSelectCategory,
  onKeyDown,
  onSlotKeyDown,
  buttonRef,
}: {
  readonly id?: string;
  readonly name: string;
  readonly summary: string;
  readonly icon?: ReactNode;
  readonly iconName?: UiIconName;
  readonly selected: boolean;
  readonly pillManaged?: boolean;
  readonly suppressHover?: boolean;
  readonly slotIndex?: number;
  readonly onSelect?: () => void;
  readonly onSelectCategory?: (id: string | null, wasSelected: boolean) => void;
  readonly onKeyDown?: (event: HostKeyEvent) => void;
  readonly onSlotKeyDown?: (slotIndex: number, event: HostKeyEvent) => void;
  readonly buttonRef?: Ref<unknown>;
  /** @deprecated Unified across Electron and GPUIX; retained for backwards compatibility. */
  readonly portable?: boolean;
}) {
  const { theme, viewport } = useHausUi();
  const dark = theme.mode === 'dark';
  const compact = viewport.width <= 760;
  const drawLocalPill = selected && !pillManaged;
  const inkColor = resolveColorToCss(
    colorToken(selected ? 'textPrimary' : 'textMuted'),
    theme,
    false,
  );
  const resolvedIcon =
    icon ??
    (iconName ? <UiIcon name={iconName} size={19} strokeWidth={1.8} color={inkColor} /> : null);

  return (
    <Pressable
      id={id ? `category-${id}` : 'category-all'}
      className={`home-category-filter ${id ? '' : 'home-category-all'}`.trim()}
      dataAttrs={{ 'data-category': id, 'data-haus-category-filter': 'shared' }}
      ariaPressed={selected}
      selected={selected}
      onActivate={() => {
        onSelectCategory?.(id ?? null, selected);
        onSelect?.();
      }}
      onKeyDown={
        onKeyDown ??
        (onSlotKeyDown && slotIndex !== undefined
          ? (event) => onSlotKeyDown(slotIndex, event)
          : undefined)
      }
      pressableRef={buttonRef}
      style={{
        layout: {
          display: 'flex',
          direction: 'row',
          alignItems: 'center',
          gap: px(9),
          minHeight: px(compact ? 48 : 50),
          padding: compact ? insets(8, 12) : insets(8, 14),
          position: 'relative',
          zIndex: 1,
          flexShrink: 0,
        },
        corners: CATEGORY_PILL_CORNERS,
        border: {
          width: 1,
          style: 'solid',
          color: drawLocalPill ? colorToken('materialEdge') : transparentColor,
        },
        material: drawLocalPill ? buildCategoryActivePillMaterial(dark) : undefined,
        shadows: drawLocalPill
          ? [{ offsetX: 0, offsetY: 1, blurRadius: 4, color: rgba(0, 0, 0, 0.08) }]
          : undefined,
        cursor: 'pointer',
        selectNone: true,
        transitionMs: pillManaged ? undefined : 160,
        states: suppressHover
          ? undefined
          : {
              hover: {
                material: new SolidMaterial(
                  selected
                    ? transparentColor
                    : mixColor(transparentColor, colorToken('ink'), 0.055),
                ),
              },
            },
      }}
    >
      {resolvedIcon}
      <Box style={{ layout: { display: 'flex', direction: 'column', gap: px(1) } }}>
        <Text
          semantic="strong"
          tone="primary"
          size={11}
          weight={600}
          style={{ typography: { lineHeight: 1.4, whiteSpace: 'nowrap' } }}
        >
          {name}
        </Text>
        <Text
          semantic="small"
          tone={selected ? 'primary' : 'muted'}
          size={9}
          style={{
            typography: { lineHeight: 1.4, whiteSpace: 'nowrap' },
            opacity: selected ? 0.78 : 1,
          }}
        >
          {summary}
        </Text>
      </Box>
      {drawLocalPill && <GlassRim preset="pill" radiusPx={25} opacity={0.7} />}
    </Pressable>
  );
});

/** @deprecated Prefer `HomeCategoryDock`; retained for legacy callers. */
export function CategoryRail({ children }: { children: ReactNode }) {
  return (
    <ScrollView
      orientation="horizontal"
      shadowSizePx={SCROLL_SHADOW_PRESETS.rail}
      hideScrollBar
      role="navigation"
      ariaLabel="Home categories"
      style={{
        layout: {
          direction: 'row',
          alignItems: 'center',
          gap: px(3),
          width: pct(100),
          minWidth: px(0),
          padding: insets(5),
          margin: insets(0, 0, 17, 0),
        },
        material: new SolidMaterial(colorToken('card')),
        border: { width: 1, color: colorToken('border') },
        corners: corners(32, 'superellipse', 1.4),
      }}
    >
      {children}
    </ScrollView>
  );
}
