/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { LightEffectOption } from '@haus/core/device';
import {
  resolveLightCapabilities,
  resolveLightPresets,
  type AdaptiveLightingConfig,
  type AdaptiveLightingEntityLike,
  type LightCapabilities,
  type SavedLightPreset,
} from '@haus/core/optimistic';
import type { LightColorPresetItem } from '../light-controls.js';
import type { LightGroupMemberItem } from '../specialty-controls.js';
import { UnifiedLightSurface, type LightSurfacePresentation } from '../controls/light-surface.js';

export function LightModalPanel({
  idPrefix,
  deviceName,
  entity,
  capabilities: explicitCapabilities,
  allEntities,
  adaptiveConfig,
  savedPresets,
  active,
  brightnessPct,
  rgb,
  hue,
  saturation,
  kelvin,
  minKelvin = 2000,
  maxKelvin = 6500,
  canToggle,
  canBrightness,
  canColor,
  canTemperature,
  effects = [],
  activeEffect,
  stopEffect,
  groupMembers,
  disabled,
  pending,
  error,
  presentation,
  presets,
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
}: {
  readonly idPrefix: string;
  readonly deviceName: string;
  readonly entity?: {
    readonly entity_id: string;
    readonly state: string;
    readonly attributes: Record<string, unknown>;
  };
  readonly capabilities?: LightCapabilities;
  readonly allEntities?: readonly AdaptiveLightingEntityLike[];
  readonly adaptiveConfig?: AdaptiveLightingConfig;
  readonly savedPresets?: readonly SavedLightPreset[];
  readonly active: boolean;
  readonly stateSubtitle?: string;
  readonly brightnessPct: number;
  readonly rgb: readonly [number, number, number];
  readonly hue: number;
  readonly saturation: number;
  readonly kelvin?: number;
  readonly minKelvin?: number;
  readonly maxKelvin?: number;
  readonly canToggle: boolean;
  readonly canBrightness: boolean;
  readonly canColor: boolean;
  readonly canTemperature: boolean;
  readonly effects?: readonly LightEffectOption[];
  readonly activeEffect?: string;
  readonly stopEffect?: string;
  readonly groupMembers?: readonly LightGroupMemberItem[];
  readonly disabled: boolean;
  readonly pending?: boolean;
  readonly error?: string | null;
  readonly presentation?: LightSurfacePresentation;
  readonly presets?: readonly LightColorPresetItem[];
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
}) {
  const declaredCapabilities = [
    ...(canToggle ? ['toggle'] : []),
    ...(canBrightness ? ['brightness'] : []),
    ...(canTemperature ? ['temperature'] : []),
    ...(canColor ? ['color'] : []),
    ...(effects.length > 0 ? ['effect'] : []),
  ];

  const synthesizedEntity = entity ?? {
    entity_id: idPrefix,
    state: active ? 'on' : 'off',
    attributes: {
      supported_color_modes: [
        ...(canColor ? ['hs'] : []),
        ...(canTemperature ? ['color_temp'] : []),
        ...(!canColor && !canTemperature && canBrightness ? ['brightness'] : []),
        ...(!canColor && !canTemperature && !canBrightness ? ['onoff'] : []),
      ],
      color_mode: canColor && !canTemperature ? 'hs' : canTemperature ? 'color_temp' : undefined,
      brightness: Math.round((brightnessPct / 100) * 255),
      rgb_color: [rgb[0], rgb[1], rgb[2]],
      hs_color: [hue, saturation],
      color_temp_kelvin: kelvin ?? 3000,
      min_color_temp_kelvin: minKelvin,
      max_color_temp_kelvin: maxKelvin,
      supports_brightness: canBrightness,
      ...(activeEffect ? { effect: activeEffect } : {}),
    },
  };

  const capabilities =
    explicitCapabilities ??
    resolveLightCapabilities(synthesizedEntity, {
      allEntities,
      adaptiveConfig,
      declaredCapabilities,
      fallbackBrightnessPct: brightnessPct,
      fallbackKelvin: kelvin,
      fallbackRgb: rgb,
    });

  const resolvedSavedPresets: readonly SavedLightPreset[] =
    savedPresets !== undefined
      ? resolveLightPresets(savedPresets)
      : presets && presets.length > 0
        ? presets.map((item, idx) => ({
            id: `legacy-${idx}-${item.name.toLowerCase().replace(/\s+/g, '-')}`,
            kind: 'color',
            rgb: [item.rgb[0], item.rgb[1], item.rgb[2]],
            label: item.name,
            createdAt: idx + 1,
          }))
        : resolveLightPresets(undefined);

  return (
    <UnifiedLightSurface
      idPrefix={idPrefix}
      deviceName={deviceName}
      capabilities={capabilities}
      savedPresets={resolvedSavedPresets}
      effects={effects}
      activeEffect={activeEffect}
      stopEffect={stopEffect}
      groupMembers={groupMembers}
      disabled={disabled}
      pending={pending}
      error={error}
      presentation={presentation}
      onToggle={onToggle}
      onBrightness={onBrightness}
      onColorRgb={onColorRgb}
      onColorHsv={onColorHsv}
      onTemperature={onTemperature}
      onToggleAdaptiveLighting={onToggleAdaptiveLighting}
      onSavePreset={onSavePreset}
      onRemovePreset={onRemovePreset}
      onSelectPreset={onSelectPreset}
      onSelectEffect={onSelectEffect}
      onOpenMember={onOpenMember}
      onSeparateGroup={onSeparateGroup}
      onOpenDetails={onOpenDetails}
    />
  );
}
