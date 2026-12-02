/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useState } from 'react';
import {
  DEFAULT_STARTER_LIGHT_PRESETS,
  hsvToRgbTriplet,
  resolveLightCapabilities,
  upsertSavedLightPreset,
  type SavedLightPreset,
} from '@haus/core/optimistic';
import { colorToken, corners, insets, pct, px } from '../../ir/geometry.js';
import { SolidMaterial } from '../../ir/materials.js';
import { Box, HausSegmentedControl, Row, Stack, Text } from '../../primitives/index.js';
import { LightModalPanel } from '../devices/modal/light-modal.js';

type StoryScenarioId =
  | 'dual'
  | 'white-only'
  | 'white-discrete'
  | 'color-only'
  | 'brightness-only'
  | 'power-only'
  | 'unavailable'
  | 'readonly'
  | 'mobile-compact'
  | 'mobile-expanded';

const SCENARIO_OPTIONS: readonly { readonly value: StoryScenarioId; readonly label: string }[] = [
  { value: 'dual', label: 'White + Color' },
  { value: 'white-only', label: 'White only' },
  { value: 'white-discrete', label: 'Discrete K' },
  { value: 'color-only', label: 'Color only' },
  { value: 'brightness-only', label: 'Dimmer' },
  { value: 'power-only', label: 'Switch' },
  { value: 'unavailable', label: 'Unavailable' },
  { value: 'readonly', label: 'Read-only' },
  { value: 'mobile-compact', label: 'Mobile Quick' },
  { value: 'mobile-expanded', label: 'Mobile Edit' },
];

/**
 * Interactive capability and responsive state matrix for the redesigned Light Control UI.
 */
export function LightControlMatrixShowcase() {
  const [scenario, setScenario] = useState<StoryScenarioId>('dual');
  const [isOn, setIsOn] = useState(true);
  const [brightnessPct, setBrightnessPct] = useState(38);
  const [kelvin, setKelvin] = useState(3000);
  const [mode, setMode] = useState<'color_temp' | 'hs'>('color_temp');
  const [hs, setHs] = useState<[number, number]>([255, 45]);
  const [rgb, setRgb] = useState<[number, number, number]>([165, 138, 250]);
  const [adaptive, setAdaptive] = useState(false);
  const [presets, setPresets] = useState<readonly SavedLightPreset[]>(
    DEFAULT_STARTER_LIGHT_PRESETS,
  );

  const modesByScenario: Record<StoryScenarioId, string[]> = {
    dual: ['color_temp', 'hs'],
    'white-only': ['color_temp'],
    'white-discrete': ['color_temp'],
    'color-only': ['hs'],
    'brightness-only': ['brightness'],
    'power-only': ['onoff'],
    unavailable: ['color_temp', 'hs'],
    readonly: ['color_temp', 'hs'],
    'mobile-compact': ['color_temp', 'hs'],
    'mobile-expanded': ['color_temp', 'hs'],
  };

  const entity = {
    entity_id: `light.sb_${scenario}`,
    state: scenario === 'unavailable' ? 'unavailable' : isOn ? 'on' : 'off',
    attributes: {
      supported_color_modes: modesByScenario[scenario],
      color_mode:
        scenario === 'color-only'
          ? 'hs'
          : scenario === 'white-only' || scenario === 'white-discrete'
            ? 'color_temp'
            : mode,
      brightness: Math.round((brightnessPct / 100) * 255),
      color_temp_kelvin: kelvin,
      min_color_temp_kelvin: 2200,
      max_color_temp_kelvin: 6500,
      ...(scenario === 'white-discrete'
        ? { color_temp_values: [2200, 2700, 3000, 4000, 5600] }
        : {}),
      hs_color: hs,
      rgb_color: rgb,
      ...(scenario === 'readonly' ? { read_only: true } : {}),
    },
  };

  const caps = resolveLightCapabilities(entity, {
    adaptiveConfig: { enabled: adaptive, managedBy: 'haus' },
  });

  const mobileFrame = scenario === 'mobile-compact' || scenario === 'mobile-expanded';

  return (
    <Stack gapPx={12} style={{ layout: { width: pct(100) } }}>
      <Row justify="between" align="center" wrap gapPx={8}>
        <Text size={13} weight={600} tone="secondary">
          Light Control Capability & Responsive Matrix
        </Text>
        <Text size={11.5} tone="muted" mono>
          {caps.appearanceLabel}
        </Text>
      </Row>

      <HausSegmentedControl<StoryScenarioId>
        id="sb-light-scenario"
        aria-label="Light capability scenario"
        value={scenario}
        options={SCENARIO_OPTIONS}
        onChange={setScenario}
      />

      <Box
        style={{
          layout: {
            width: pct(100),
            maxWidth: px(mobileFrame ? 390 : 620),
            padding: insets(16),
          },
          material: new SolidMaterial(colorToken('surfaceSecondary')),
          border: { width: 1, color: colorToken('borderSubtle') },
          corners: corners(22),
        }}
      >
        <LightModalPanel
          idPrefix={`sb-matrix-${scenario}`}
          deviceName="Side Lamp"
          entity={entity}
          capabilities={caps}
          savedPresets={presets}
          active={caps.isOn}
          brightnessPct={caps.brightnessPct}
          rgb={caps.rgb}
          hue={caps.hue}
          saturation={caps.saturation}
          kelvin={caps.kelvin ?? undefined}
          minKelvin={caps.minKelvin}
          maxKelvin={caps.maxKelvin}
          canToggle={caps.canToggle}
          canBrightness={caps.canDim}
          canColor={caps.canColor}
          canTemperature={caps.canColorTemp}
          disabled={false}
          presentation={
            scenario === 'mobile-compact'
              ? 'compact-sheet'
              : scenario === 'mobile-expanded'
                ? 'expanded-sheet'
                : 'desktop'
          }
          onToggle={() => setIsOn((v) => !v)}
          onBrightness={(pctVal) => {
            setBrightnessPct(pctVal);
            if (pctVal > 0) setIsOn(true);
          }}
          onTemperature={(nextK) => {
            setMode('color_temp');
            setKelvin(nextK);
          }}
          onColorRgb={(nextRgb) => {
            setMode('hs');
            setRgb(nextRgb);
          }}
          onColorHsv={(h, s) => {
            setMode('hs');
            setHs([h, s]);
            const next = hsvToRgbTriplet(h, s);
            setRgb([next[0], next[1], next[2]]);
          }}
          onToggleAdaptiveLighting={setAdaptive}
          onSavePreset={() => {
            setPresets((cur) =>
              upsertSavedLightPreset(
                cur,
                caps.activeMode === 'color'
                  ? {
                      kind: 'color',
                      rgb: caps.rgb,
                      hue: caps.hue,
                      saturation: caps.saturation,
                      hex: caps.hex,
                    }
                  : { kind: 'white', kelvin: caps.kelvin ?? 3000 },
              ),
            );
          }}
          onOpenDetails={() => setScenario('dual')}
        />
      </Box>
    </Stack>
  );
}
