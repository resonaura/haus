/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useEffect, useRef, type Ref } from 'react';
import {
  colorToken,
  corners,
  insets,
  mixColor,
  parseColorInput,
  px,
  rgba,
  SolidMaterial,
} from '@kgx/ir';
import { Box, Pressable, ScrollView, Text, useKgxUi } from '@kgx/ui';
import { keepElementVisibleInScroll, resolveColorToCss } from '@kgx/host';
import { getCategoryMetadata, isDeviceCategory } from '../../categories/index.js';
import { UiIcon } from '../icon.js';
import { categoryIconName, type HomeCategoryDockItem } from './filter.js';

function accentOf(id: string) {
  const { accentColor } = getCategoryMetadata(isDeviceCategory(id) ? id : 'other');
  return parseColorInput(accentColor, colorToken('textMuted'));
}

function CategoryBadge({
  item,
  selected,
  badgeRef,
  onPress,
}: {
  readonly item: HomeCategoryDockItem;
  readonly selected: boolean;
  readonly badgeRef?: Ref<unknown>;
  readonly onPress: () => void;
}) {
  const { theme, viewport } = useKgxUi();
  const accent = accentOf(item.id);
  return (
    <Pressable
      id={`category-${item.id}`}
      className="home-category-badge"
      dataAttrs={{ 'data-category': item.id }}
      ariaPressed={selected}
      selected={selected}
      onActivate={onPress}
      pressableRef={badgeRef}
      style={{
        layout: {
          display: 'flex',
          direction: 'row',
          alignItems: 'center',
          gap: px(9),
          minHeight: px(48),
          padding: insets(7, 17, 7, 13),
          flexShrink: 0,
        },
        corners: corners(999, 'round'),
        border: {
          width: 1,
          style: 'solid',
          color: selected
            ? accent
            : colorToken(viewport.highContrast ? 'textMuted' : 'materialEdge'),
        },
        material: new SolidMaterial(
          selected ? mixColor(colorToken('card'), accent, 0.2) : colorToken('card'),
        ),
        shadows: [{ offsetX: 0, offsetY: 2, blurRadius: 8, color: rgba(0, 0, 0, 0.06) }],
        cursor: 'pointer',
        selectNone: true,
        transitionMs: viewport.reducedMotion ? undefined : 160,
        states: { pressed: { transform: { scale: 0.96 } } },
      }}
    >
      {item.icon ?? (
        <UiIcon
          name={categoryIconName(item.id)}
          size={21}
          strokeWidth={2}
          color={resolveColorToCss(accent, theme, false)}
        />
      )}
      <Box style={{ layout: { display: 'flex', direction: 'column' } }}>
        <Text
          semantic="strong"
          size={12.5}
          weight={600}
          style={{ typography: { lineHeight: 1.35, whiteSpace: 'nowrap' } }}
        >
          {item.name}
        </Text>
        <Text
          semantic="small"
          tone={selected ? 'primary' : 'muted'}
          size={10.5}
          style={{ typography: { lineHeight: 1.35, whiteSpace: 'nowrap' } }}
        >
          {item.summary}
        </Text>
      </Box>
    </Pressable>
  );
}

/**
 * How the home is doing, one badge for each kind of device. A badge shows only its devices, and
 * all of them again when it is pressed once more. The row leaves with the page, and is as wide as
 * the screen, which `bleedX` says how to reach.
 */
export function HomeCategoryBadges({
  categories,
  selected,
  bleedX,
  onSelect,
}: {
  readonly categories: readonly HomeCategoryDockItem[];
  readonly selected: string | null;
  readonly bleedX: number;
  readonly onSelect: (id: string | null) => void;
}) {
  const { viewport } = useKgxUi();
  const row = useRef<unknown>(null);
  const chosen = useRef<unknown>(null);

  useEffect(() => {
    if (!selected || !row.current || !chosen.current) return;
    keepElementVisibleInScroll(row.current, chosen.current, {
      axis: 'x',
      align: 'center',
      reducedMotion: viewport.reducedMotion,
    });
  }, [selected, viewport.reducedMotion]);

  return (
    <ScrollView
      id="home-category-badges"
      scrollId="home-category-badges"
      orientation="horizontal"
      hideScrollBar
      role="navigation"
      ariaLabel="Home categories"
      scrollRef={row}
      style={{
        layout: { direction: 'row', flexShrink: 0, margin: insets(-10, -bleedX, 12, -bleedX) },
      }}
    >
      <Box
        style={{
          layout: {
            display: 'flex',
            direction: 'row',
            gap: px(9),
            flexShrink: 0,
            // Room for the shadows, which the list would cut.
            padding: insets(4, bleedX, 12, bleedX),
          },
        }}
      >
        {categories.map((item) => (
          <CategoryBadge
            key={item.id}
            item={item}
            selected={item.id === selected}
            badgeRef={item.id === selected ? chosen : undefined}
            onPress={() => onSelect(item.id === selected ? null : item.id)}
          />
        ))}
      </Box>
    </ScrollView>
  );
}
