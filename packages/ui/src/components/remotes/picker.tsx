/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useMemo, useState } from 'react';
import { colorToken, corners, px } from '../../ir/geometry.js';
import { SolidMaterial } from '../../ir/materials.js';
import { Pressable, Row, Stack, Text, TextInput } from '../../primitives/index.js';
import { UiIcon } from '../icon.js';
import { RemoteGlyph } from './glyph.js';
import { useLucideCatalog } from './lucide.js';

/** Shown before the user types: the glyphs remotes actually use. */
export const SUGGESTED_REMOTE_ICONS: readonly string[] = [
  'power',
  'power-off',
  'volume-2',
  'volume-1',
  'volume-x',
  'play',
  'pause',
  'square',
  'skip-back',
  'skip-forward',
  'rewind',
  'fast-forward',
  'house',
  'menu',
  'settings',
  'info',
  'arrow-left',
  'arrow-up',
  'arrow-down',
  'arrow-right',
  'undo-2',
  'tv',
  'mic',
  'mic-off',
  'hash',
  'plus',
  'minus',
  'x',
  'check',
  'star',
  'heart',
  'lightbulb',
  'sun',
  'moon',
  'fan',
  'snowflake',
  'flame',
  'thermometer',
  'wifi',
  'music',
  'film',
  'clapperboard',
  'gamepad-2',
  'list',
  'search',
  'rotate-ccw',
  'captions',
  'repeat',
  'shuffle',
  'cast',
  'clock',
  'bell',
  'lock',
  'sparkles',
];

const MAX_RESULTS = 72;

export function RemoteIconPicker({
  value,
  onChange,
}: {
  readonly value?: string;
  readonly onChange: (icon: string | undefined) => void;
}) {
  const [query, setQuery] = useState('');
  const catalog = useLucideCatalog(true);
  const needle = query.trim().toLowerCase().replaceAll(' ', '-');
  const names = useMemo(() => {
    if (!catalog) return SUGGESTED_REMOTE_ICONS;
    if (!needle) return SUGGESTED_REMOTE_ICONS.filter((name) => catalog.has(name));
    const all = [...catalog.keys()];
    const starts = all.filter((name) => name.startsWith(needle));
    const rest = all.filter((name) => !name.startsWith(needle) && name.includes(needle));
    return [...starts, ...rest].slice(0, MAX_RESULTS);
  }, [catalog, needle]);

  return (
    <Stack gapPx={8}>
      <Row
        gapPx={8}
        style={{
          layout: {
            height: px(34),
            padding: { top: px(0), bottom: px(0), left: px(10), right: px(10) },
          },
          material: new SolidMaterial(colorToken('controlFill')),
          border: { width: 1, color: colorToken('border') },
          corners: corners(10),
        }}
      >
        <UiIcon name="search" size={14} />
        <TextInput
          id="remote-icon-search"
          ariaLabel="Search icons"
          placeholder={catalog ? `Search ${catalog.size} Lucide icons` : 'Loading icons…'}
          value={query}
          onChange={setQuery}
          style={{
            layout: { flexGrow: 1, minWidth: px(0), height: px(30) },
            typography: { size: 12.5, color: colorToken('textPrimary') },
          }}
        />
      </Row>
      <Row gapPx={6} wrap style={{ layout: { maxHeight: px(190), overflow: 'auto' } }}>
        {names.map((name) => {
          const active = name === value;
          return (
            <Pressable
              key={name}
              id={`remote-icon-${name}`}
              title={name}
              ariaLabel={name}
              ariaPressed={active}
              style={{
                layout: {
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  width: px(36),
                  height: px(36),
                  flexShrink: 0,
                },
                material: new SolidMaterial(
                  active ? colorToken('accent', 0.2) : colorToken('controlFill'),
                ),
                border: {
                  width: active ? 2 : 1,
                  color: active ? colorToken('accent') : colorToken('borderSubtle'),
                },
                corners: corners(10),
                cursor: 'pointer',
                states: { hover: { material: new SolidMaterial(colorToken('controlFillHover')) } },
              }}
              onActivate={() => onChange(active ? undefined : name)}
            >
              <RemoteGlyph name={name} size={18} />
            </Pressable>
          );
        })}
        {names.length === 0 && (
          <Text size={12} tone="muted">
            No icon named “{query.trim()}”.
          </Text>
        )}
      </Row>
    </Stack>
  );
}
