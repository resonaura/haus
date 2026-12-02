/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import {
  filterPresetsForCapabilities,
  isPresetActiveForLight,
  presetPreviewRgb,
  type LightCapabilities,
  type SavedLightPreset,
} from '@haus/core/optimistic';
import { colorToken, corners, pct, px, rgba } from '../../../ir/geometry.js';
import { SolidMaterial } from '../../../ir/materials.js';
import { useHausUi } from '../../../primitives/context.js';
import { Box, Pressable, Row } from '../../../primitives/index.js';
import { resolveColorToCss } from '../../../renderers/contract.js';
import { UiIcon } from '../../icon.js';

/**
 * Saved preset swatch bar supporting mode-aware filtering, active ring indication,
 * unambiguous '+' save action, and secondary press removal.
 */
export function SavedLightColorsRow({
  idPrefix,
  presets,
  capabilities,
  disabled,
  maxVisible = 6,
  onSelectPreset,
  onSaveCurrent,
  onRemovePreset,
  trailingSlot,
}: {
  readonly idPrefix: string;
  readonly presets: readonly SavedLightPreset[];
  readonly capabilities: Pick<
    LightCapabilities,
    'canColorTemp' | 'canColor' | 'activeMode' | 'kelvin' | 'hex' | 'isOn'
  >;
  readonly disabled: boolean;
  readonly maxVisible?: number;
  readonly onSelectPreset: (preset: SavedLightPreset) => void;
  readonly onSaveCurrent?: () => void;
  readonly onRemovePreset?: (presetId: string) => void;
  readonly trailingSlot?: React.ReactNode;
}) {
  const { theme } = useHausUi();
  const dark = theme.mode === 'dark';
  const filtered = filterPresetsForCapabilities(presets, capabilities).slice(0, maxVisible);

  return (
    <Row gapPx={8} align="center" wrap style={{ layout: { width: pct(100) } }}>
      {filtered.map(({ preset, supported }) => {
        const [r, g, b] = presetPreviewRgb(preset);
        const active = isPresetActiveForLight(preset, capabilities);
        const swatchDisabled = disabled || !supported;
        const swatchLabel =
          preset.label ??
          (preset.kind === 'white' ? `${preset.kelvin ?? 3000} K white` : (preset.hex ?? 'Color'));

        return (
          <Pressable
            key={preset.id}
            id={`${idPrefix}-preset-${preset.id}`}
            ariaLabel={`${swatchLabel}${supported ? '' : ' (not supported by this light)'}`}
            ariaPressed={active}
            disabled={swatchDisabled}
            onActivate={() => onSelectPreset(preset)}
            onSecondaryPress={
              !disabled && onRemovePreset ? () => onRemovePreset(preset.id) : undefined
            }
            style={{
              layout: {
                width: px(38),
                height: px(38),
                alignItems: 'center',
                justifyContent: 'center',
              },
              corners: corners(19, 'round'),
              border: {
                width: active ? 2 : 0,
                color: active
                  ? dark
                    ? rgba(255, 255, 255, 0.92)
                    : rgba(24, 24, 28, 0.85)
                  : rgba(0, 0, 0, 0),
              },
              opacity: swatchDisabled ? 0.35 : 1,
              cursor: swatchDisabled ? 'default' : 'pointer',
              transitionMs: 140,
              states: !swatchDisabled ? { pressed: { transform: { scale: 0.92 } } } : undefined,
            }}
          >
            <Box
              style={{
                layout: { width: px(30), height: px(30) },
                corners: corners(15, 'round'),
                material: new SolidMaterial(rgba(r, g, b, 1)),
                border: {
                  width: 1,
                  color: dark ? rgba(255, 255, 255, 0.16) : rgba(0, 0, 0, 0.12),
                },
                pointerEvents: 'none',
              }}
            />
          </Pressable>
        );
      })}

      {onSaveCurrent && (
        <Pressable
          id={`${idPrefix}-preset-add`}
          ariaLabel="Save current light appearance"
          disabled={disabled}
          onActivate={onSaveCurrent}
          style={{
            layout: {
              width: px(34),
              height: px(34),
              alignItems: 'center',
              justifyContent: 'center',
            },
            corners: corners(17, 'round'),
            material: new SolidMaterial(colorToken('surfaceSecondary')),
            border: { width: 1, color: colorToken('borderSubtle') },
            opacity: disabled ? 0.45 : 1,
            cursor: disabled ? 'default' : 'pointer',
            transitionMs: 140,
            states: !disabled
              ? {
                  hover: { material: new SolidMaterial(colorToken('surfaceHover')) },
                  pressed: { transform: { scale: 0.92 } },
                }
              : undefined,
          }}
        >
          <Box style={{ pointerEvents: 'none' }}>
            <UiIcon
              name="plus"
              size={16}
              strokeWidth={2}
              color={resolveColorToCss(colorToken('textPrimary'), theme, false)}
            />
          </Box>
        </Pressable>
      )}

      {trailingSlot}
    </Row>
  );
}
