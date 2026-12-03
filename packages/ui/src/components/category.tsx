/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { colorToken, corners, insets, pct, px, rgba, transparentColor } from '../ir/geometry.js';
import {
  BackdropMaterial,
  GradientMaterial,
  LiquidGlassMaterial,
  SolidMaterial,
} from '../ir/materials.js';
import { useHausUi } from '../primitives/context.js';
import { Box } from '../primitives/elements.js';
import { GlassRim } from '../primitives/glass-rim.js';
import { LensOverlay } from '../primitives/kit/lens-overlay.js';
import { useSlidingLensRail, type LensRailSlot } from '../primitives/kit/lens-rail.js';
import { ProgressiveBlur, ScrollView } from '../primitives/media.js';
import { keepElementVisibleInScroll, readScrollLeft } from '../renderers/scroll-handle.js';
import { SCROLL_SHADOW_PRESETS } from '../renderers/scroll-shadow.js';
import { createLensMaterial } from '../tokens/controls.js';
import {
  areCategoryDockPropsEqual,
  buildCategoryActivePillMaterial,
  CATEGORY_PILL_CORNERS,
  CategoryFilter,
  categoryIconName,
  categoryLensCorners,
  categoryLensRimRadius,
  CategoryRail,
  resolvePersistentBarGlass,
  type HomeCategoryDockGlass,
  type HomeCategoryDockItem,
  type HomeCategoryDockProps,
} from './category/filter.js';

export {
  CategoryFilter,
  categoryLensCorners,
  categoryLensRimRadius,
  CategoryRail,
  resolvePersistentBarGlass,
  type HomeCategoryDockGlass,
  type HomeCategoryDockItem,
  type HomeCategoryDockProps,
};

const DIVIDER_ADVANCE_PX = 13;
const RAIL_GAP_PX = 3;
const LENS_SHADOWS = [
  { offsetX: 0, offsetY: 6, blurRadius: 14, color: colorToken('glassLensDrop', 0.82) },
] as const;

export const HomeCategoryDock = memo(function HomeCategoryDock({
  categories,
  selected,
  onSelect,
  bleedX,
  stickyTopPx = 0,
  railScrollId = 'home-category-rail',
  liquidGlass,
  dockRef,
  dockSurfaceTokens,
  filterOverlay,
}: HomeCategoryDockProps) {
  const { theme, viewport } = useHausUi();
  const dark = theme.mode === 'dark';
  const compact = viewport.width <= 760;
  const pillHeight = compact ? 48 : 50;
  const railRef = useRef<unknown>(null);
  const activeButtonRef = useRef<unknown>(null);
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;

  const [optimisticSelected, setOptimisticSelected] = useState<string | null>(selected);
  const prevSelectedPropRef = useRef(selected);
  if (prevSelectedPropRef.current !== selected) {
    prevSelectedPropRef.current = selected;
    if (optimisticSelected !== selected) {
      setOptimisticSelected(selected);
    }
  }
  const effectiveSelected = optimisticSelected;

  const glassEnabled = Boolean(liquidGlass?.enabled && !viewport.reducedTransparency);
  const resolvedBleedX = bleedX ?? (compact ? 19 : viewport.width <= 1180 ? 25 : 32);

  const itemKeys = useMemo<readonly (string | null)[]>(
    () => [null, ...categories.map((c) => c.id)],
    [categories],
  );
  const selectedIndex = Math.max(0, itemKeys.indexOf(effectiveSelected));

  const [itemWidths, setItemWidths] = useState<Readonly<Record<number, number>>>({});
  const allMeasured = useMemo(
    () => itemKeys.length > 0 && itemKeys.every((_, idx) => (itemWidths[idx] ?? 0) > 0),
    [itemKeys, itemWidths],
  );

  const slots = useMemo<readonly LensRailSlot[]>(() => {
    let cursor = 0;
    return itemKeys.map((_, idx) => {
      const w = itemWidths[idx] ?? 108;
      const slot = { left: cursor, width: w };
      cursor += w + (idx === 0 ? DIVIDER_ADVANCE_PX : RAIL_GAP_PX);
      return slot;
    });
  }, [itemKeys, itemWidths]);

  const commitSlot = useCallback(
    (index: number, viaDrag: boolean): number | false => {
      if (index < 0 || index >= itemKeys.length) return false;
      const targetKey = itemKeys[index] ?? null;
      const nextKey = viaDrag
        ? targetKey
        : targetKey === null || effectiveSelected === targetKey
          ? null
          : targetKey;
      setOptimisticSelected(nextKey);
      onSelectRef.current(nextKey);
      return nextKey === null ? 0 : index;
    },
    [effectiveSelected, itemKeys],
  );

  const rail = useSlidingLensRail({
    slots,
    measured: allMeasured,
    selectedIndex,
    pillHeight,
    lensOffsetLeft: () => 5 - readScrollLeft(railRef.current),
    lensOffsetTop: 5,
    growX: 20,
    growY: 14,
    reducedMotion: viewport.reducedMotion,
    onCommit: commitSlot,
  });

  const handleFilterActivate = useCallback(
    (id: string | null) => {
      const idx = id === null ? 0 : itemKeys.indexOf(id);
      if (idx >= 0) rail.activateSlot(idx);
    },
    [itemKeys, rail],
  );

  const recordWidth = useCallback((idx: number, width: number) => {
    if (width <= 0) return;
    setItemWidths((prev) =>
      Math.abs((prev[idx] ?? 0) - width) > 0.5 ? { ...prev, [idx]: width } : prev,
    );
  }, []);

  useEffect(() => {
    const container = railRef.current;
    const button = activeButtonRef.current;
    if (!container || !button) return undefined;
    const keepVisible = () => {
      keepElementVisibleInScroll(container, button, {
        axis: 'x',
        align: 'center',
        reducedMotion: viewport.reducedMotion,
      });
    };
    keepVisible();
    if (
      typeof ResizeObserver !== 'undefined' &&
      typeof Element !== 'undefined' &&
      container instanceof Element
    ) {
      const observer = new ResizeObserver(keepVisible);
      observer.observe(container);
      return () => observer.disconnect();
    }
    return undefined;
  }, [selected, viewport.width, viewport.reducedMotion]);

  const resolvedGlass = useMemo(
    () => resolvePersistentBarGlass(liquidGlass, dark),
    [dark, liquidGlass],
  );

  const dockMaterial = useMemo(
    () =>
      viewport.reducedTransparency
        ? new SolidMaterial(colorToken('card'))
        : glassEnabled
          ? new LiquidGlassMaterial({
              tintColor: dark ? rgba(14, 14, 14, 0.56) : rgba(250, 250, 250, 0.56),
              blurRadius: resolvedGlass.blurRadius,
              refractionStrength: resolvedGlass.refractionStrength,
              chromaticDispersion: resolvedGlass.chromaticDispersion,
              bevelWidth: resolvedGlass.bevelWidth,
              ior: resolvedGlass.ior,
              saturation: resolvedGlass.saturation,
              darkenedEdge: resolvedGlass.darkenedEdge,
              tintOpacity: resolvedGlass.tintOpacity,
              rimPreset: 'none',
            })
          : new BackdropMaterial(
              {
                blurRadius: liquidGlass?.blurPx ?? 30,
                saturation: 1.45,
                tintColor: dark ? rgba(14, 14, 14, 0.86) : rgba(250, 250, 250, 0.72),
                tintOpacity: dark ? 0.86 : 0.72,
              },
              { fallbackColor: colorToken('card') },
            ),
    [dark, glassEnabled, liquidGlass?.blurPx, resolvedGlass, viewport.reducedTransparency],
  );

  const activePillMaterial = useMemo(() => buildCategoryActivePillMaterial(dark), [dark]);

  const lensMaterial = useMemo(
    () =>
      createLensMaterial(theme, {
        refractionStrength: 24,
        chromaticDispersion: 1.1,
        magnification: 1.06,
        blurRadius: 0,
      }),
    [theme],
  );

  return (
    <Box
      id="home-category-layer"
      className="home-category-layer"
      dataAttrs={{
        'data-haus-category-layer': 'shared',
        'data-liquid-glass': glassEnabled || undefined,
      }}
      style={{
        layout: {
          position: 'sticky',
          inset: { top: px(stickyTopPx) },
          zIndex: 20,
          width: pct(100),
          padding: compact ? insets(4, 0, 15, 0) : insets(4, 0, 16, 0),
          margin: compact ? insets(-4, -5, 0, -5) : insets(-4, 0, 0, 0),
          overflow: 'visible',
        },
      }}
    >
      {filterOverlay}
      {!viewport.reducedTransparency && stickyTopPx <= 0 && (
        <Box
          className="home-category-progressive-blur"
          ariaHidden
          dataAttrs={{ 'data-haus-category-blur': 'shared' }}
          style={{
            layout: {
              position: 'absolute',
              inset: {
                top: px(-4),
                right: px(-resolvedBleedX),
                bottom: px(-18),
                left: px(-resolvedBleedX),
              },
            },
            pointerEvents: 'none',
          }}
        >
          <ProgressiveBlur
            edge="top"
            maxRadius={resolvedGlass.progressiveBlurRadius}
            start={0}
            style={{ layout: { position: 'absolute', inset: insets(0) } }}
          />
          <Box
            ariaHidden
            style={{
              layout: {
                position: 'absolute',
                inset: { top: px(0), right: px(0), left: px(0) },
                height: px(compact ? 30 : 34),
              },
              pointerEvents: 'none',
              material: new GradientMaterial(
                [
                  { offset: 0, color: colorToken('canvas', 0.88) },
                  { offset: 0.5, color: colorToken('canvas', 0.24) },
                  { offset: 1, color: transparentColor },
                ],
                180,
                'linear',
              ),
            }}
          />
        </Box>
      )}
      <Box
        id="home-category-dock"
        semantic="nav"
        boxRef={dockRef}
        className="home-category-dock"
        ariaLabel="Home categories"
        dataAttrs={{ 'data-haus-category-dock': 'shared' }}
        surfaceTokens={dockSurfaceTokens}
        style={{
          layout: {
            position: 'relative',
            zIndex: 0,
            alignSelf: 'start',
            maxWidth: pct(100),
            padding: insets(5),
          },
          corners: corners(32, 'superellipse', 1.4),
          border: {
            width: 1,
            style: 'solid',
            color: viewport.highContrast ? colorToken('textMuted') : colorToken('materialEdge'),
          },
          shadows: [{ offsetX: 0, offsetY: 6, blurRadius: 22, color: rgba(0, 0, 0, 0.15) }],
        }}
      >
        {/* Keep optical backdrop as a sibling so foreground text and LensOverlay never nest inside SVG backdrop-filter. */}
        <Box
          ariaHidden
          style={{
            layout: { position: 'absolute', inset: insets(0), zIndex: 0, overflow: 'hidden' },
            corners: corners(32, 'superellipse', 1.4),
            material: dockMaterial,
            pointerEvents: 'none',
          }}
        />
        {!viewport.reducedTransparency && !glassEnabled && (
          <Box
            ariaHidden
            style={{
              layout: { position: 'absolute', inset: insets(0), zIndex: 0 },
              corners: corners(31, 'superellipse', 1.4),
              pointerEvents: 'none',
              material: new GradientMaterial(
                [
                  { offset: 0, color: rgba(255, 255, 255, dark ? 0.025 : 0.05) },
                  { offset: 0.55, color: transparentColor },
                ],
                165,
                'linear',
              ),
            }}
          />
        )}
        <ScrollView
          id={railScrollId}
          scrollId={railScrollId}
          className="home-category-rail"
          orientation="horizontal"
          shadowSizePx={SCROLL_SHADOW_PRESETS.rail}
          hideScrollBar
          scrollRef={railRef}
          onScroll={() => {
            rail.syncLensPosition();
          }}
          style={{
            layout: {
              position: 'relative',
              zIndex: 1,
              display: 'flex',
              direction: 'row',
              alignItems: 'center',
              maxWidth: pct(100),
              minWidth: px(0),
            },
            corners: CATEGORY_PILL_CORNERS,
          }}
        >
          <Box
            style={{
              layout: {
                position: 'relative',
                display: 'flex',
                direction: 'row',
                alignItems: 'center',
                gap: px(RAIL_GAP_PX),
                flexShrink: 0,
                contain: 'layout style',
              },
              selectNone: true,
            }}
            onPointerDownEvent={rail.onPointerDownEvent}
            onPointerMoveEvent={rail.onPointerMoveEvent}
            onPointerUpEvent={rail.onPointerUpEvent}
            onPointerCancel={rail.onPointerCancel}
          >
            {allMeasured && (
              <Box
                ariaHidden
                motionLayer={rail.initialPillLayer}
                motionLayerRef={rail.pillLayerRef}
                style={{
                  layout: {
                    position: 'absolute',
                    inset: { top: px(0), left: px(0) },
                  },
                  corners: CATEGORY_PILL_CORNERS,
                  border: { width: 1, style: 'solid', color: colorToken('materialEdge') },
                  material: activePillMaterial,
                  shadows: [{ offsetX: 0, offsetY: 1, blurRadius: 4, color: rgba(0, 0, 0, 0.08) }],
                  pointerEvents: 'none',
                }}
              >
                <GlassRim preset="pill" radiusPx={25} opacity={0.7} />
              </Box>
            )}

            <Box
              boxRef={effectiveSelected === null ? activeButtonRef : undefined}
              style={{ layout: { display: 'inline-flex', zIndex: 1, flexShrink: 0 } }}
              onLayout={(sz) => recordWidth(0, sz.width)}
            >
              <CategoryFilter
                name="All"
                summary="Your home"
                selected={effectiveSelected === null}
                pillManaged={allMeasured}
                suppressHover={rail.dragging}
                iconName="house"
                slotIndex={0}
                onSlotKeyDown={rail.handleKeyDown}
                onSelectCategory={handleFilterActivate}
              />
            </Box>

            <Box
              className="home-category-divider"
              ariaHidden
              style={{
                layout: { width: px(1), height: px(24), margin: insets(0, 3), flexShrink: 0 },
                material: new SolidMaterial(colorToken('border')),
                pointerEvents: 'none',
              }}
            />

            {categories.map((category, idx) => {
              const slotIndex = idx + 1;
              const active = effectiveSelected === category.id;
              return (
                <Box
                  key={category.id}
                  boxRef={active ? activeButtonRef : undefined}
                  style={{ layout: { display: 'inline-flex', zIndex: 1, flexShrink: 0 } }}
                  onLayout={(sz) => recordWidth(slotIndex, sz.width)}
                >
                  <CategoryFilter
                    id={category.id}
                    name={category.name}
                    summary={category.summary}
                    selected={active}
                    pillManaged={allMeasured}
                    suppressHover={rail.dragging}
                    icon={category.icon}
                    iconName={category.icon ? undefined : categoryIconName(category.id)}
                    slotIndex={slotIndex}
                    onSlotKeyDown={rail.handleKeyDown}
                    onSelectCategory={handleFilterActivate}
                  />
                </Box>
              );
            })}
          </Box>
        </ScrollView>
        <GlassRim preset="dock" radiusPx={31} opacity={0.76} />
        <LensOverlay
          controller={rail.lensController}
          enabled={allMeasured && !viewport.reducedTransparency}
          material={lensMaterial}
          corners={categoryLensCorners(compact)}
          shadows={LENS_SHADOWS}
          rimRadiusPx={categoryLensRimRadius(compact)}
          rimOpacity={0.92}
          zIndex={5}
        />
      </Box>
    </Box>
  );
}, areCategoryDockPropsEqual);
