/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { describe, expect, it } from 'vitest';
import {
  AutomationExecutor,
  Availability,
  DeviceCategory,
  DeviceRegistry,
  ExecutionMode,
  ExecutionStatus,
  LocalAutomationEngine,
  StepStatus,
  onOffCapability,
  type AutomationExecutorEnvironment,
  type HausAutomationRule,
  type HausScene,
} from '@haus/core';
import { createSceneMemberDispatcher } from '../../src/home/scene-dispatch.js';

function makeDeviceRegistry(): DeviceRegistry {
  const registry = new DeviceRegistry();
  registry.registerDevice({
    id: 'dev.ha-light',
    name: 'Living Room Ceiling',
    category: DeviceCategory.Lighting,
    source: { externalId: 'dev.ha-light', instanceId: 'ha-1' },
    connectivity: { protocol: 'virtual' },
    availability: Availability.Online,
    endpoints: [
      {
        id: 'ep.ha-light',
        name: 'Ceiling',
        readings: {},
        capabilities: [onOffCapability],
        sourceOwner: { domain: 'ha', protocol: 'virtual', externalId: 'light.ceiling' },
      },
    ],
  });
  registry.registerDevice({
    id: 'dev.mqtt-light',
    name: 'Desk Strip',
    category: DeviceCategory.Lighting,
    source: { externalId: 'dev.mqtt-light', instanceId: 'mqtt-1' },
    availability: Availability.Online,
    connectivity: { protocol: 'mqtt' },
    endpoints: [
      {
        id: 'ep.mqtt-light',
        name: 'Strip',
        readings: {},
        capabilities: [onOffCapability],
        sourceOwner: { domain: 'mqtt', protocol: 'mqtt', externalId: 'zigbee2mqtt/desk' },
      },
    ],
  });
  return registry;
}

function makeEnv(
  overrides: Partial<AutomationExecutorEnvironment>,
): AutomationExecutorEnvironment {
  return {
    now: () => new Date(),
    getEndpointState: () => undefined,
    executeDeviceCommand: async () => {},
    activateScene: async () => {},
    callScript: async () => {},
    sendNotification: async () => {},
    ...overrides,
  };
}

describe('Hub Scene Parallel Dispatch & Automation Regression Guard (Wave 2A)', () => {
  it('dispatches independent scene members in parallel so a slow device does not delay fast devices', async () => {
    const timeline: string[] = [];
    const executor = new AutomationExecutor(
      makeEnv({
        async executeDeviceCommand(endpointId) {
          timeline.push(`start:${endpointId}`);
          const delayMs = endpointId === 'ep.slow' ? 60 : 2;
          await new Promise((r) => setTimeout(r, delayMs));
          timeline.push(`done:${endpointId}`);
        },
      }),
    );
    const scene: HausScene = {
      schemaVersion: 1,
      id: 'scene.parallel_evening',
      name: 'Parallel Evening',
      members: [
        { endpointId: 'ep.slow', targetState: { on_off: true } },
        { endpointId: 'ep.fast-1', targetState: { on_off: true } },
        { endpointId: 'ep.fast-2', targetState: { on_off: true } },
        { endpointId: 'ep.fast-3', targetState: { on_off: true } },
      ],
    };

    const record = await executor.executeScene(scene);
    expect(record.status).toBe(ExecutionStatus.Completed);
    expect(record.stepResults).toHaveLength(4);
    expect(record.stepResults.every((r) => r.status === StepStatus.Completed)).toBe(true);

    const slowDoneIdx = timeline.indexOf('done:ep.slow');
    expect(slowDoneIdx).toBeGreaterThan(-1);
    for (const fast of ['ep.fast-1', 'ep.fast-2', 'ep.fast-3']) {
      expect(timeline.indexOf(`start:${fast}`)).toBeLessThan(slowDoneIdx);
      expect(timeline.indexOf(`done:${fast}`)).toBeLessThan(slowDoneIdx);
    }
  });

  it('isolates member timeouts and errors with accurate partial-success reporting', async () => {
    const executor = new AutomationExecutor(
      makeEnv({
        sceneMemberTimeoutMs: 35,
        async executeDeviceCommand(endpointId) {
          if (endpointId === 'ep.hung') {
            await new Promise((r) => setTimeout(r, 200));
            return;
          }
          if (endpointId === 'ep.broken') {
            throw new Error('device_unreachable');
          }
        },
      }),
    );
    const scene: HausScene = {
      schemaVersion: 1,
      id: 'scene.partial_fault',
      name: 'Partial Fault',
      members: [
        { endpointId: 'ep.ok-1', targetState: { on_off: true } },
        { endpointId: 'ep.hung', targetState: { on_off: true } },
        { endpointId: 'ep.broken', targetState: { on_off: true } },
        { endpointId: 'ep.ok-2', targetState: { on_off: true } },
      ],
    };

    const record = await executor.executeScene(scene);
    expect(record.status).toBe(ExecutionStatus.Partial);
    expect(record.stepResults[0]?.status).toBe(StepStatus.Completed);
    expect(record.stepResults[1]?.status).toBe(StepStatus.Failed);
    expect(record.stepResults[2]?.status).toBe(StepStatus.Failed);
    expect(record.stepResults[3]?.status).toBe(StepStatus.Completed);
  });

  it('coalesces multi-attribute light targets atomically via createSceneMemberDispatcher', async () => {
    const devices = makeDeviceRegistry();
    const calls: Array<{
      endpointId: string;
      capability: string;
      command: string;
      params?: Record<string, unknown>;
    }> = [];
    const applySceneMember = createSceneMemberDispatcher({
      devices,
      resolveEndpointId: (ref) => ref,
      async executeDeviceCommand(endpointId, capability, command, params) {
        calls.push({ endpointId, capability, command, params });
      },
    });

    const handled = await applySceneMember(
      'ep.ha-light',
      { on_off: true, brightness: 65, color_temp_kelvin: 2900 },
      1.5,
    );
    expect(handled).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toEqual({
      endpointId: 'ep.ha-light',
      capability: 'on_off',
      command: 'turn_on',
      params: { brightness: 65, color_temp_kelvin: 2900, transition: 1.5 },
    });

    // MQTT with conflicting native color_temp + color_hsv falls back to per-capability dispatch.
    const conflictHandled = await applySceneMember('ep.mqtt-light', {
      on_off: true,
      color_temp: 3000,
      color_hsv: { h: 120, s: 80, v: 50 },
    });
    expect(conflictHandled).toBe(false);
  });

  it('allows a LocalAutomationEngine rule to activate a scene by stable ID when conditions match', async () => {
    const activated: string[] = [];
    const engine = new LocalAutomationEngine(
      makeEnv({
        getEndpointState: (ep, prop) =>
          ep === 'ep.sensor' && prop === 'occupancy' ? true : undefined,
        async activateScene(sceneId) {
          activated.push(sceneId);
        },
      }),
    );
    const rule: HausAutomationRule = {
      schemaVersion: 1,
      id: 'auto.arrival_scene',
      name: 'Arrival Scene',
      enabled: true,
      mode: ExecutionMode.Single,
      triggers: [
        {
          type: 'state',
          endpointId: 'ep.sensor',
          property: 'occupancy',
          to: true,
        },
      ],
      conditions: [
        {
          type: 'state',
          endpointId: 'ep.sensor',
          property: 'occupancy',
          operator: '==',
          value: true,
        },
      ],
      actions: [
        {
          type: 'action',
          action: {
            kind: 'activate_scene',
            payload: { sceneId: 'scene.parallel_evening' },
          },
        },
      ],
    };

    engine.registerRule(rule);
    const records = await engine.dispatch({
      type: 'state',
      endpointId: 'ep.sensor',
      property: 'occupancy',
      from: false,
      to: true,
    });
    expect(records).toHaveLength(1);
    expect(records[0]?.status).toBe(ExecutionStatus.Completed);
    expect(activated).toEqual(['scene.parallel_evening']);
  });
});
