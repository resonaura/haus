/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { useEffect, useState } from 'react';
import type { LightEffectOption } from '@haus/core/device';
import {
  hexToRgb,
  hsvToRgbTriplet,
  normalizeHexInput,
  resolveLightPresets,
  type LightAppearanceMode,
  type LightCapabilities,
  type SavedLightPreset,
} from '@haus/core/optimistic';
import { useTouchBar } from '@haus/touchbar/react';
import { colorToken, corners, insets, pct, px, rgba } from '../../../ir/geometry.js';
import { SolidMaterial } from '../../../ir/materials.js';
import { useHausUi } from '../../../primitives/context.js';
import {
  Box,
  Divider,
  HausSegmentedControl,
  HausSwitch,
  Row,
  Stack,
  Text,
  TextInput,
} from '../../../primitives/index.js';
import { LightEffectsPanel } from '../light-effects.js';
import { LightGroupPanel, type LightGroupMemberItem } from '../specialty-controls.js';
import { HueSaturationField } from './color-field.js';
import { MobileLightSheetContent } from './light-sheet.js';
import { SavedLightColorsRow } from './saved-colors.js';
import { DeviceControlSurface } from './surface-shell.js';
import { VerticalBrightnessControl } from './vertical-brightness.js';
import { WhiteTemperatureControl } from './white-temperature.js';

export type LightSurfacePresentation = 'auto' | 'desktop' | 'compact-sheet' | 'expanded-sheet';

export interface LightSurfaceProps {
  readonly idPrefix: string;
  readonly deviceName: string;
  readonly capabilities: LightCapabilities;
  readonly savedPresets?: readonly SavedLightPreset[];
  readonly effects?: readonly LightEffectOption[];
  readonly activeEffect?: string;
  readonly stopEffect?: string;
  readonly groupMembers?: readonly LightGroupMemberItem[];
  readonly disabled: boolean;
  readonly pending?: boolean;
  readonly error?: string | null;
  readonly presentation?: LightSurfacePresentation;
  readonly onToggle?: () => void;
  readonly onBrightness?: (pctValue: number) => void;
  readonly onColorRgb: (rgb: [number, number, number]) => void;
  readonly onColorHsv: (hue: number, sat: number) => void;
  readonly onTemperature: (kelvin: number) => void;
  readonly onToggleAdaptiveLighting?: (enabled: boolean) => void;
  readonly onSavePreset?: () => void;
  readonly onRemovePreset?: (presetId: string) => void;
  readonly onSelectPreset?: (preset: SavedLightPreset) => void;
  readonly onSelectEffect?: (effect: string) => void;
  readonly onOpenMember?: (id: string) => void;
  readonly onSeparateGroup?: () => void;
  readonly onOpenDetails?: () => void;
}

export function UnifiedLightSurface({
  idPrefix,
  deviceName,
  capabilities: caps,
  savedPresets,
  effects = [],
  activeEffect,
  stopEffect,
  groupMembers,
  disabled,
  pending,
  error,
  presentation = 'auto',
  onToggle,
  onBrightness,
  onColorRgb,
  onColorHsv,
  onTemperature,
  onToggleAdaptiveLighting,
  onSavePreset,
  onRemovePreset,
  onSelectPreset,
  onSelectEffect,
  onOpenMember,
  onSeparateGroup,
  onOpenDetails,
}: LightSurfaceProps) {
  const { viewport } = useHausUi();
  const effectiveDisabled = disabled || !caps.commandReady;
  const presets = resolveLightPresets(savedPresets);

  const isMobileForm =
    presentation === 'compact-sheet' ||
    presentation === 'expanded-sheet' ||
    (presentation === 'auto' && viewport.width < 560);

  const [mobileExpanded, setMobileExpanded] = useState(presentation === 'expanded-sheet');
  useEffect(() => {
    if (presentation === 'compact-sheet') setMobileExpanded(false);
    else if (presentation === 'expanded-sheet') setMobileExpanded(true);
  }, [presentation]);

  const [modeOverride, setModeOverride] = useState<LightAppearanceMode | null>(null);
  const effectiveMode: LightAppearanceMode =
    modeOverride &&
    ((modeOverride === 'white' && caps.canColorTemp) || (modeOverride === 'color' && caps.canColor))
      ? modeOverride
      : (caps.activeMode ?? (caps.canColorTemp ? 'white' : 'color'));

  useEffect(() => {
    if (caps.activeMode) setModeOverride(null);
  }, [caps.activeMode, caps.entityId]);

  const [hexDraft, setHexDraft] = useState(caps.hex);
  const [hexError, setHexError] = useState(false);
  useEffect(() => {
    setHexDraft(caps.hex);
    setHexError(false);
  }, [caps.hex]);

  useTouchBar(
    {
      title: deviceName,
      context: idPrefix,
      items:
        caps.canToggle && onToggle
          ? [
              {
                id: 'power',
                label: caps.isOn ? 'Turn off' : 'Turn on',
                disabled: effectiveDisabled,
              },
            ]
          : [],
    },
    () => onToggle?.(),
    20,
  );

  const handleModeSwitch = (nextMode: LightAppearanceMode) => {
    setModeOverride(nextMode);
  };

  const applyPreset = (preset: SavedLightPreset) => {
    if (effectiveDisabled) return;
    if (onSelectPreset) {
      if (preset.kind === 'white' && caps.canColorTemp) setModeOverride('white');
      else if (preset.kind === 'color' && caps.canColor) setModeOverride('color');
      onSelectPreset(preset);
      return;
    }
    if (preset.kind === 'white' && preset.kelvin !== undefined && caps.canColorTemp) {
      setModeOverride('white');
      onTemperature(preset.kelvin);
    } else if (preset.kind === 'color' && caps.canColor) {
      setModeOverride('color');
      const nextRgb =
        preset.rgb ??
        (preset.hue !== undefined && preset.saturation !== undefined
          ? hsvToRgbTriplet(preset.hue, preset.saturation)
          : ([255, 255, 255] as const));
      onColorRgb([nextRgb[0], nextRgb[1], nextRgb[2]]);
    }
  };

  const commitHex = () => {
    const parsed = hexToRgb(hexDraft);
    if (!parsed) {
      setHexError(true);
      setHexDraft(caps.hex);
      return;
    }
    const normalized = normalizeHexInput(hexDraft) ?? caps.hex;
    setHexError(false);
    setHexDraft(normalized);
    if (!effectiveDisabled && caps.canColor) {
      setModeOverride('color');
      onColorRgb([parsed[0], parsed[1], parsed[2]]);
    }
  };

  const hasAppearanceControls = caps.canColorTemp || caps.canColor;
  const hasSecondaryPane =
    hasAppearanceControls || effects.length > 0 || Boolean(groupMembers?.length);

  const hexInputNode = caps.canColor ? (
    <Box style={{ layout: { width: px(92) } }}>
      <TextInput
        id={`${idPrefix}-hex`}
        ariaLabel="HEX color value"
        value={hexDraft}
        placeholder="#FFFFFF"
        maxLength={7}
        disabled={effectiveDisabled}
        onChange={(next) => {
          setHexError(false);
          setHexDraft(next.toUpperCase());
        }}
        onSubmit={commitHex}
        onBlur={commitHex}
        style={{
          layout: { padding: insets(4, 10) },
          material: new SolidMaterial(colorToken('surfaceSecondary')),
          border: {
            width: 1,
            color: hexError ? rgba(235, 78, 72, 0.85) : colorToken('borderSubtle'),
          },
          corners: corners(10),
          typography: { color: colorToken('textPrimary'), size: 12.5, fontFamily: 'mono' },
        }}
      />
    </Box>
  ) : undefined;

  const adaptiveRow =
    effectiveMode === 'white' && caps.canAdaptiveLighting && onToggleAdaptiveLighting ? (
      <Stack gapPx={10} style={{ layout: { width: pct(100) } }}>
        <Divider />
        <Row justify="between" align="center" style={{ layout: { width: pct(100) } }}>
          <Stack gapPx={2} style={{ layout: { flexGrow: 1 } }}>
            <Text size={13.5} weight={500}>
              Adaptive Lighting
            </Text>
            {(caps.adaptive.manualOverride || caps.adaptive.managedBy === 'native') && (
              <Text size={11} tone="muted">
                {caps.adaptive.manualOverride
                  ? 'Paused for manual adjustment'
                  : 'Managed by Home Assistant'}
              </Text>
            )}
          </Stack>
          <HausSwitch
            id={`${idPrefix}-adaptive`}
            aria-label="Adaptive Lighting"
            checked={caps.adaptive.enabled && !caps.adaptive.manualOverride}
            disabled={effectiveDisabled}
            onChange={(next) => onToggleAdaptiveLighting(next)}
          />
        </Row>
      </Stack>
    ) : null;

  const appearanceEditor = (compactLayout: boolean) => (
    <Stack gapPx={compactLayout ? 12 : 16} style={{ layout: { width: pct(100) } }}>
      {caps.supportsWhiteAndColor && (
        <HausSegmentedControl<LightAppearanceMode>
          id={`${idPrefix}-mode`}
          aria-label="Light mode"
          value={effectiveMode}
          options={[
            { value: 'white', label: 'White', disabled: effectiveDisabled },
            { value: 'color', label: 'Color', disabled: effectiveDisabled },
          ]}
          onChange={handleModeSwitch}
        />
      )}

      {effectiveMode === 'white' && caps.canColorTemp && caps.kelvin !== null && (
        <WhiteTemperatureControl
          id={`${idPrefix}-temperature`}
          kelvin={caps.kelvin}
          bounds={caps.kelvinBounds}
          disabled={effectiveDisabled}
          showBounds={!compactLayout}
          onCommitKelvin={(next) => {
            setModeOverride('white');
            onTemperature(next);
          }}
        />
      )}

      {effectiveMode === 'color' && caps.canColor && (
        <HueSaturationField
          id={`${idPrefix}-color-field`}
          hue={caps.hue}
          saturation={caps.saturation}
          height={compactLayout ? 132 : 148}
          disabled={effectiveDisabled}
          onCommitHs={(h, s, nextRgb) => {
            setModeOverride('color');
            if (onColorHsv) onColorHsv(h, s);
            else onColorRgb([nextRgb[0], nextRgb[1], nextRgb[2]]);
          }}
        />
      )}

      {(caps.canColorTemp || caps.canColor) && (
        <Stack gapPx={8} style={{ layout: { width: pct(100) } }}>
          {!compactLayout && (
            <Row justify="between" align="center" style={{ layout: { width: pct(100) } }}>
              <Text size={12.5} tone="secondary" weight={500}>
                Saved colors
              </Text>
              {effectiveMode === 'color' ? hexInputNode : null}
            </Row>
          )}
          <SavedLightColorsRow
            idPrefix={idPrefix}
            presets={presets}
            capabilities={{ ...caps, activeMode: effectiveMode }}
            disabled={effectiveDisabled}
            maxVisible={compactLayout ? 5 : 6}
            onSelectPreset={applyPreset}
            onSaveCurrent={onSavePreset}
            onRemovePreset={onRemovePreset}
            trailingSlot={compactLayout && effectiveMode === 'color' ? hexInputNode : undefined}
          />
        </Stack>
      )}

      {adaptiveRow}
    </Stack>
  );

  // Mobile Progressive Disclosure (Compact Quick Control -> Inline White/Color Editor)
  if (isMobileForm) {
    return (
      <DeviceControlSurface
        availability={caps.availability}
        readOnly={caps.readOnly}
        pending={pending}
        error={error}
      >
        <MobileLightSheetContent
          idPrefix={idPrefix}
          capabilities={caps}
          presets={presets}
          expanded={mobileExpanded}
          hasAppearanceControls={hasAppearanceControls}
          disabled={effectiveDisabled}
          onToggle={onToggle}
          onBrightness={onBrightness}
          onSelectPreset={applyPreset}
          onExpand={() => setMobileExpanded(true)}
          onCollapse={() => setMobileExpanded(false)}
          onOpenDetails={onOpenDetails}
          expandedEditor={appearanceEditor(true)}
        />
      </DeviceControlSurface>
    );
  }

  // Desktop Single-Surface Layout (centered primary when simple, two-column when rich)
  return (
    <DeviceControlSurface
      availability={caps.availability}
      readOnly={caps.readOnly}
      pending={pending}
      error={error}
      footer={
        <>
          {effects.length > 0 && onSelectEffect && (
            <Box style={{ layout: { width: pct(100) } }}>
              <LightEffectsPanel
                idPrefix={idPrefix}
                options={effects}
                active={activeEffect}
                stop={stopEffect}
                disabled={effectiveDisabled}
                onSelect={onSelectEffect}
              />
            </Box>
          )}
          {groupMembers && groupMembers.length > 0 && onOpenMember && onSeparateGroup && (
            <LightGroupPanel
              members={groupMembers}
              disabled={effectiveDisabled}
              onOpenMember={onOpenMember}
              onSeparate={onSeparateGroup}
            />
          )}
        </>
      }
    >
      {!hasSecondaryPane ? (
        <Stack
          align="center"
          gapPx={14}
          style={{ layout: { width: pct(100), padding: insets(8, 0) } }}
        >
          <VerticalBrightnessControl
            id={`${idPrefix}-brightness`}
            variant="desktop"
            isOn={caps.isOn}
            brightnessPct={caps.brightnessPct}
            appearanceRgb={caps.appearanceRgb}
            canToggle={caps.canToggle}
            canDim={caps.canDim}
            disabled={effectiveDisabled}
            onToggle={onToggle}
            onCommitBrightness={onBrightness}
          />
        </Stack>
      ) : (
        <Row
          gapPx={28}
          align="start"
          style={{ layout: { width: pct(100), padding: insets(4, 0) } }}
        >
          <Box style={{ layout: { width: px(136), alignItems: 'center' } }}>
            <VerticalBrightnessControl
              id={`${idPrefix}-brightness`}
              variant="desktop"
              isOn={caps.isOn}
              brightnessPct={caps.brightnessPct}
              appearanceRgb={caps.appearanceRgb}
              canToggle={caps.canToggle}
              canDim={caps.canDim}
              disabled={effectiveDisabled}
              onToggle={onToggle}
              onCommitBrightness={onBrightness}
            />
          </Box>
          <Box style={{ layout: { flexGrow: 1, minWidth: px(240) } }}>
            {appearanceEditor(false)}
          </Box>
        </Row>
      )}
    </DeviceControlSurface>
  );
}
