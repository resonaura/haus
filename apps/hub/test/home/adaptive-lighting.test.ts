/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { describe, expect, it } from 'vitest';
import { Availability, createColorTempCapability, DeviceCategory, onOffCapability } from '@haus/core';
import { HAUS_ADAPTIVE_COMMAND_TAG } from '@haus/core/optimistic';
import { DefaultPreferencesService } from '../../src/preferences/preferences.service.js';
import { StandaloneHomeService } from '../../src/home/home.service.js';
import { AdaptiveLightingEngine } from '../../src/home/adaptive/service.js';

describe('Hub Adaptive Lighting & Light Preferences persistence', () => {
  it('validates and stores lightPresets and adaptiveLighting in DefaultPreferencesService', async () => {
    const service = new DefaultPreferencesService();
    const initial = await service.get();
    const updated = await service.patch(initial.revision, {
      lightPresets: [
        { id: 'w1', kind: 'white', kelvin: 3000, createdAt: 10 },
        { id: 'c1', kind: 'color', hex: '#A58AFA', rgb: [165, 138, 250], createdAt: 20 },
      ],
      adaptiveLighting: {
        'light.side_lamp': { enabled: true, managedBy: 'haus', timeZone: 'America/New_York' },
      },
    });
    expect(updated.conflict).toBeUndefined();
    expect(updated.value.lightPresets).toHaveLength(2);
    expect(updated.value.adaptiveLighting).toMatchObject({
      'light.side_lamp': { enabled: true, managedBy: 'haus' },
    });

    await expect(
      service.patch(updated.revision, { lightPresets: 'not-an-array' }),
    ).rejects.toThrow('invalid_shared_config');
  });

  it('coerces manual overrides, coalesces identical ticks, and avoids running over native AL', async () => {
    const dispatched: Array<{ endpointId: string; params: Record<string, unknown> }> = [];
    let currentTime = new Date('2026-06-15T13:00:00-04:00');
    let nativeOwned = false;
    let isOn = true;
    const states = new Map<string, Record<string, unknown>>([
      ['ep-light', { state: 'on', color_temp_kelvin: 3000 }],
    ]);

    const engine = new AdaptiveLightingEngine({
      persistence: { save: async () => {}, remove: async () => {} },
      resolveEndpointId: (id) => id,
      getEndpointBounds: () => ({ minKelvin: 2200, maxKelvin: 6000, step: 100 }),
      getEndpointState: (id) => states.get(id),
      isEndpointOn: () => isOn,
      isEndpointAvailable: () => true,
      isNativeOwned: () => nativeOwned,
      now: () => currentTime,
      tickMs: 60_000,
      dispatchCommand: async (endpointId, _cap, _cmd, params) => {
        dispatched.push({ endpointId, params });
        states.set(endpointId, { ...states.get(endpointId), ...params });
      },
    });

    await engine.setEnabled('ep-light', true, { timeZone: 'America/New_York' });
    expect(dispatched).toHaveLength(1);
    expect(dispatched[0]?.params[HAUS_ADAPTIVE_COMMAND_TAG]).toBe(true);

    // Repeating reconcile at the same minute coalesces cleanly without duplicate command.
    expect(await engine.reconcileAll(currentTime)).toBe(0);
    expect(dispatched).toHaveLength(1);

    // User manual temperature change enables manual override and prevents automatic updates.
    await engine.handleExternalCommand('ep-light', 'color_temp', 'set_color_temp', {
      color_temp_kelvin: 2400,
    });
    expect(engine.getConfig('ep-light')?.manualOverride).toBe(true);
    currentTime = new Date('2026-06-15T23:30:00-04:00');
    await engine.reconcileAll(currentTime);
    expect(dispatched).toHaveLength(1);

    // Turning off and back on clears override and resumes circadian schedule (night -> 2200K).
    isOn = true;
    await engine.handleStateTransition('ep-light', { state: 'off' }, { state: 'on' });
    expect(engine.getConfig('ep-light')?.manualOverride).toBe(false);
    expect(dispatched.at(-1)?.params.color_temp_kelvin).toBe(2200);

    // Native ownership blocks Haus-managed activation so both never run together.
    nativeOwned = true;
    await expect(engine.setEnabled('ep-light', true)).rejects.toThrow(
      'adaptive_lighting_managed_natively',
    );
    engine.dispose();
  });

  it('integrates AdaptiveLightingEngine with StandaloneHomeService command pipeline', async () => {
    const home = new StandaloneHomeService();
    const sent: Array<{ capability: string; params?: Record<string, unknown> }> = [];
    home.registerCommandHandler('matter', (_ep, cap, _cmd, params) => {
      sent.push({ capability: cap, params });
    });
    home.registerDevice({
      id: 'dev-lamp',
      name: 'Side Lamp',
      category: DeviceCategory.Lighting,
      source: { externalId: 'dev-lamp', instanceId: 'matter-1' },
      sourceRefs: [{ protocol: 'matter', externalId: 'dev-lamp' }],
      connectivity: { protocol: 'matter' },
      availability: Availability.Online,
      endpoints: [
        {
          id: 'ep-lamp',
          name: 'Side Lamp',
          readings: {},
          capabilities: [onOffCapability, createColorTempCapability(2200, 6500)],
        },
      ],
    });
    await home.updateEndpointState('ep-lamp', { state: 'on', on_off: true, color_temp_kelvin: 3000 });
    expect(home.getEndpointState('ep-lamp')).toMatchObject({ state: 'on', on_off: true });
    const cfg = await home.setAdaptiveLighting('ep-lamp', true, { timeZone: 'UTC' });
    expect(cfg.enabled).toBe(true);
    expect(home.getEndpointState('ep-lamp')).toMatchObject({ [HAUS_ADAPTIVE_COMMAND_TAG]: true });
    expect(sent).not.toHaveLength(0);
    expect(sent.some((item) => item.params?.[HAUS_ADAPTIVE_COMMAND_TAG] === true)).toBe(true);
    await home.onModuleDestroy();
  });
});
