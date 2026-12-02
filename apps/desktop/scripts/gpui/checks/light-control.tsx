/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { createTestRoot, hasNativeTestRenderer } from '@gpuix/react/testing';
import { resolveLightCapabilities } from '@haus/core/optimistic';
import type { HassEntity, Snapshot } from '@haus/ha/types';
import type { HausAccessory } from '@haus/ha/view/types';
import { LightModalPanel } from '@haus/ui/components';
import { GPUIX_CONTENT_HOST } from '@haus/ui/gpui';
import { HausUiProvider } from '@haus/ui/primitives';
import { requireGpuiBun } from '../../../src/gpui/bun.js';
import { DeviceDetailsModal } from '../../../src/gpui/home/device-modal.js';
import type { DeviceControl } from '../../../src/gpui/home/cards.js';
import type { HomeDevice } from '../../../src/gpui/home/model.js';

requireGpuiBun();
assert(hasNativeTestRenderer, 'GPUIX native test renderer is required for light-control check');

const outDir = resolve(process.argv[2] ?? '/tmp/haus-light-check');
mkdirSync(outDir, { recursive: true });

function makeLightEntity(colorMode: 'color_temp' | 'hs', state = 'on'): HassEntity {
  return {
    entity_id: 'light.side_lamp',
    state,
    last_changed: '2026-11-30T12:00:00Z',
    attributes: {
      friendly_name: 'Side Lamp',
      supported_color_modes: ['color_temp', 'hs'],
      color_mode: colorMode,
      brightness: 97,
      color_temp_kelvin: 3000,
      min_color_temp_kelvin: 2200,
      max_color_temp_kelvin: 6500,
      hs_color: [255, 45],
      rgb_color: [165, 138, 250],
    },
  };
}

function makeDevice(entity: HassEntity): HomeDevice {
  const accessory: HausAccessory = {
    id: entity.entity_id,
    primaryEntityId: entity.entity_id,
    entityIds: [entity.entity_id],
    name: 'Side Lamp',
    areaId: 'narnia',
    category: 'lights',
    manufacturer: 'Haus',
    model: 'Studio Bulb',
    availability: entity.state === 'unavailable' ? 'unavailable' : 'available',
    capabilities: ['toggle', 'brightness', 'temperature', 'color', 'adaptive-lighting'],
    state: entity,
    secondaryEntities: [],
  };
  return {
    id: entity.entity_id,
    accessory,
    name: 'Side Lamp',
    category: 'lights',
    categoryLabel: 'Lights',
    state: entity.state === 'unavailable' ? 'Unavailable' : '38%',
    available: entity.state !== 'unavailable',
    active: entity.state === 'on',
    pending: false,
    favorite: false,
    accent: '#a58afa',
    iconName: 'lightbulb',
    deviceIcon: {
      name: 'Side Lamp',
      primaryEntityId: entity.entity_id,
      category: 'lights',
      manufacturer: 'Haus',
      model: 'Studio Bulb',
    },
    stateKey: entity.state,
  };
}

function makeSnapshot(entity: HassEntity): Snapshot {
  return {
    states: [entity],
    areas: [{ area_id: 'narnia', name: 'Narnia' }],
    entities: [{ entity_id: entity.entity_id, device_id: 'dev-lamp' }],
    devices: [{ id: 'dev-lamp', name: 'Side Lamp', manufacturer: 'Haus', model: 'Studio Bulb' }],
    services: { light: { turn_on: {}, turn_off: {}, toggle: {} } },
    config: { location_name: 'Home', unit_system: { temperature: '°C' } },
    user: { id: 'u1', name: 'Andrii', is_admin: true },
  };
}

function boundsOf(renderer: ReturnType<typeof createTestRoot>['renderer'], testId: string) {
  const node = renderer.findByTestId(testId);
  assert(node, `Missing testId="${testId}"`);
  const bounds = renderer.getElementBounds(node.id);
  assert(bounds && bounds.width > 0 && bounds.height > 0, `Missing bounds for "${testId}"`);
  return bounds;
}

function clickId(renderer: ReturnType<typeof createTestRoot>['renderer'], testId: string) {
  const bounds = boundsOf(renderer, testId);
  renderer.nativeSimulateClick(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2, 0);
  renderer.dispatchNativeEvents();
  renderer.flush();
}

const calls: Array<{ target: unknown; intent: string; value: unknown }> = [];
const onControl: DeviceControl = (target, intent, value) => {
  calls.push({ target, intent, value });
};

for (const colorMode of ['color_temp', 'hs'] as const) {
  const entity = makeLightEntity(colorMode);
  const root = createTestRoot({ width: 980, height: 760 });
  try {
    root.render(
      <HausUiProvider
        mode="dark"
        viewportWidth={980}
        viewportHeight={760}
        contentHost={GPUIX_CONTENT_HOST}
      >
        <DeviceDetailsModal
          device={makeDevice(entity)}
          snapshot={makeSnapshot(entity)}
          demo
          disabled={false}
          canFavorite
          onClose={() => undefined}
          onControl={onControl}
          onFavorite={() => undefined}
        />
      </HausUiProvider>,
    );
    root.renderer.flush();
    root.renderer.captureScreenshot(resolve(outDir, `light-desktop-dark-${colorMode}.png`));

    const prefix = `control-${entity.entity_id}`;
    const brightBounds = boundsOf(root.renderer, `${prefix}-brightness`);
    assert(
      brightBounds.width >= 96 && brightBounds.height >= 200,
      'Expected tall vertical brightness track',
    );
    boundsOf(root.renderer, `${prefix}-brightness-power`);
    if (colorMode === 'color_temp') {
      boundsOf(root.renderer, `${prefix}-temperature`);
      boundsOf(root.renderer, `${prefix}-adaptive`);
      clickId(root.renderer, `${prefix}-adaptive`);
      clickId(root.renderer, `${prefix}-mode-color`);
      boundsOf(root.renderer, `${prefix}-color-field`);
      clickId(root.renderer, `${prefix}-preset-preset-color-lavender`);
      assert(
        calls.some((c) => c.intent === 'color'),
        'Selecting a color swatch after switching to Color tab should emit color command',
      );
    } else {
      boundsOf(root.renderer, `${prefix}-color-field`);
      boundsOf(root.renderer, `${prefix}-hex`);
    }
  } finally {
    root.unmount();
  }
}

// Render Mobile Compact + Expanded Color sheets cleanly inside narrow GPUIX test root.
for (const pres of ['compact-sheet', 'expanded-sheet'] as const) {
  const entity = makeLightEntity(pres === 'compact-sheet' ? 'color_temp' : 'hs');
  const caps = resolveLightCapabilities(entity);
  const root = createTestRoot({ width: 410, height: 680 });
  try {
    root.render(
      <HausUiProvider
        mode="dark"
        viewportWidth={390}
        viewportHeight={680}
        contentHost={GPUIX_CONTENT_HOST}
      >
        <LightModalPanel
          idPrefix={`gpui-${pres}`}
          deviceName="Side Lamp"
          entity={entity}
          capabilities={caps}
          active={caps.isOn}
          brightnessPct={caps.brightnessPct}
          rgb={caps.rgb}
          hue={caps.hue}
          saturation={caps.saturation}
          kelvin={caps.kelvin ?? undefined}
          canToggle={caps.canToggle}
          canBrightness={caps.canDim}
          canColor={caps.canColor}
          canTemperature={caps.canColorTemp}
          disabled={false}
          presentation={pres}
          onToggle={() => undefined}
          onBrightness={() => undefined}
          onColorRgb={() => undefined}
          onColorHsv={() => undefined}
          onTemperature={() => undefined}
          onToggleAdaptiveLighting={() => undefined}
          onSavePreset={() => undefined}
          onOpenDetails={() => undefined}
        />
      </HausUiProvider>,
    );
    root.renderer.flush();
    root.renderer.captureScreenshot(resolve(outDir, `light-mobile-${pres}.png`));
  } finally {
    root.unmount();
  }
}

console.log(`PASSED light-control check (${calls.length} commands observed)`);
