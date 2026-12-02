/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import type { ReactNode } from 'react';
import type { LightCapabilities, RgbTriplet, SavedLightPreset } from '@haus/core/optimistic';
import { colorToken, corners, pct, px, rgba } from '../../../ir/geometry.js';
import { SolidMaterial } from '../../../ir/materials.js';
import { useHausUi } from '../../../primitives/context.js';
import { Box, Divider, Pressable, Row, Stack, Text } from '../../../primitives/index.js';
import { resolveColorToCss } from '../../../renderers/contract.js';
import { UiIcon } from '../../icon.js';
import { SavedLightColorsRow } from './saved-colors.js';
import { VerticalBrightnessControl } from './vertical-brightness.js';

/**
 * Progressive-disclosure mobile sheet body for Light control:
 * Compact Quick Control (brightness bar + quick swatches + appearance ring) <-> Inline White/Color Editor.
 */
export function MobileLightSheetContent({
  idPrefix,
  capabilities: caps,
  presets,
  expanded,
  hasAppearanceControls,
  disabled,
  onToggle,
  onBrightness,
  onSelectPreset,
  onExpand,
  onCollapse,
  onOpenDetails,
  expandedEditor,
}: {
  readonly idPrefix: string;
  readonly capabilities: LightCapabilities;
  readonly presets: readonly SavedLightPreset[];
  readonly expanded: boolean;
  readonly hasAppearanceControls: boolean;
  readonly disabled: boolean;
  readonly onToggle?: () => void;
  readonly onBrightness?: (pctValue: number) => void;
  readonly onSelectPreset: (preset: SavedLightPreset) => void;
  readonly onExpand: () => void;
  readonly onCollapse: () => void;
  readonly onOpenDetails?: () => void;
  readonly expandedEditor: ReactNode;
}) {
  const { theme } = useHausUi();
  const dark = theme.mode === 'dark';
  const primaryInk = resolveColorToCss(colorToken('textPrimary'), theme, false);
  const secondaryInk = resolveColorToCss(colorToken('textSecondary'), theme, false);
  const [ar, ag, ab]: RgbTriplet = caps.appearanceRgb;

  if (!expanded || !hasAppearanceControls) {
    return (
      <Stack align="center" gapPx={16} style={{ layout: { width: pct(100) } }}>
        <VerticalBrightnessControl
          id={`${idPrefix}-brightness`}
          variant="quick"
          isOn={caps.isOn}
          brightnessPct={caps.brightnessPct}
          appearanceRgb={caps.appearanceRgb}
          canToggle={caps.canToggle}
          canDim={caps.canDim}
          disabled={disabled}
          onToggle={onToggle}
          onCommitBrightness={onBrightness}
        />

        {hasAppearanceControls && (
          <Stack align="center" gapPx={10} style={{ layout: { width: pct(100) } }}>
            <Row justify="between" align="center" gapPx={8} style={{ layout: { width: pct(100) } }}>
              <Box style={{ layout: { flexGrow: 1 } }}>
                <SavedLightColorsRow
                  idPrefix={`${idPrefix}-quick`}
                  presets={presets}
                  capabilities={caps}
                  disabled={disabled}
                  maxVisible={4}
                  onSelectPreset={onSelectPreset}
                />
              </Box>
              <Pressable
                id={`${idPrefix}-expand-appearance`}
                ariaLabel="Edit white temperature or color"
                disabled={disabled}
                onActivate={onExpand}
                style={{
                  layout: {
                    width: px(44),
                    height: px(44),
                    alignItems: 'center',
                    justifyContent: 'center',
                  },
                  corners: corners(22, 'round'),
                  border: {
                    width: 2,
                    color: dark ? rgba(255, 255, 255, 0.85) : rgba(24, 24, 28, 0.75),
                  },
                  cursor: disabled ? 'default' : 'pointer',
                }}
              >
                <Box
                  style={{
                    layout: { width: px(32), height: px(32) },
                    corners: corners(16, 'round'),
                    material: new SolidMaterial(rgba(ar, ag, ab, 1)),
                  }}
                />
              </Pressable>
            </Row>
            <Text size={12.5} tone="secondary">
              {caps.appearanceLabel}
            </Text>
          </Stack>
        )}

        {onOpenDetails && (
          <Stack gapPx={10} style={{ layout: { width: pct(100) } }}>
            <Divider />
            <Pressable
              id={`${idPrefix}-device-details`}
              ariaLabel="Open device details"
              onActivate={onOpenDetails}
              style={{
                layout: {
                  width: pct(100),
                  minHeight: px(44),
                  alignItems: 'center',
                  justifyContent: 'center',
                },
                cursor: 'pointer',
              }}
            >
              <Row gapPx={6} align="center" justify="center">
                <Text size={13.5} tone="secondary" weight={500}>
                  Device details
                </Text>
                <UiIcon name="chevron-right" size={14} color={secondaryInk} />
              </Row>
            </Pressable>
          </Stack>
        )}
      </Stack>
    );
  }

  return (
    <Stack align="center" gapPx={14} style={{ layout: { width: pct(100) } }}>
      <VerticalBrightnessControl
        id={`${idPrefix}-brightness`}
        variant="compact"
        isOn={caps.isOn}
        brightnessPct={caps.brightnessPct}
        appearanceRgb={caps.appearanceRgb}
        canToggle={caps.canToggle}
        canDim={caps.canDim}
        disabled={disabled}
        onToggle={onToggle}
        onCommitBrightness={onBrightness}
      />

      {expandedEditor}

      <Pressable
        id={`${idPrefix}-collapse-appearance`}
        ariaLabel="Collapse color and temperature editor"
        onActivate={onCollapse}
        style={{
          layout: {
            width: pct(100),
            minHeight: px(44),
            alignItems: 'center',
            justifyContent: 'center',
          },
          cursor: 'pointer',
        }}
      >
        <Row gapPx={6} align="center" justify="center">
          <Text size={13.5} weight={600}>
            Done
          </Text>
          <UiIcon name="chevron-up" size={14} color={primaryInk} />
        </Row>
      </Pressable>
    </Stack>
  );
}
