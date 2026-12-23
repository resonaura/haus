/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { describe, expect, it } from 'vitest';
import {
  AutomationExecutor,
  describeRun,
  readRun,
  readRuns,
  type AutomationExecutorEnvironment,
  type ScriptStep,
} from '../../src/automation/index.js';

const device = (id: string): ScriptStep => ({
  type: 'action',
  action: {
    kind: 'device_command',
    payload: { endpointId: id, capability: 'on_off', command: 'turn_on' },
  },
});

function executor(over: Partial<AutomationExecutorEnvironment> = {}) {
  return new AutomationExecutor({
    getEndpointState: () => undefined,
    executeDeviceCommand: async (id) => {
      if (id === 'gone') throw new Error('mqtt_endpoint_offline');
    },
    activateScene: async () => undefined,
    callScript: async () => undefined,
    sendNotification: async () => undefined,
    now: () => new Date(0),
    ...over,
  });
}
const script = (steps: readonly ScriptStep[]) => ({
  schemaVersion: 1 as const,
  id: 'evening',
  name: 'Evening',
  steps,
});

describe('how a run went', () => {
  it('names the device of each step, and does not call a run whole that lost one', async () => {
    const run = readRun(
      await executor().executeScript(
        script([{ type: 'parallel', steps: [device('gone'), device('lamp')] }]),
      ),
    );
    expect(run?.status).toBe('partial');
    expect(run?.parts).toHaveLength(2);
    expect(run?.parts).toContainEqual({
      target: { kind: 'endpoint', id: 'gone' },
      outcome: 'offline',
    });
    expect(run?.parts).toContainEqual({
      target: { kind: 'endpoint', id: 'lamp' },
      outcome: 'done',
    });
  });

  it('is not done when the scene that it runs is not, and goes on after it', async () => {
    const heard: string[] = [];
    const run = readRun(
      await executor({
        activateScene: async () => 'partial',
        executeDeviceCommand: async (id) => void heard.push(id),
      }).executeScript(
        script([
          { type: 'action', action: { kind: 'activate_scene', payload: { sceneId: 'dinner' } } },
          device('lamp'),
        ]),
      ),
    );
    expect(heard).toEqual(['lamp']);
    expect(run).toMatchObject({
      status: 'partial',
      parts: [{ target: { kind: 'scene', id: 'dinner' }, outcome: 'failed' }, { outcome: 'done' }],
    });
  });

  it('reads the record of a hub in firmware, which numbers its things', () => {
    const run = readRun({
      sceneId: 8,
      executionId: 41,
      status: 'unknown',
      stepResults: [
        { deviceId: 3, status: 'confirmed', reason: 'none' },
        { deviceId: 99, status: 'rejected', reason: 'device_offline' },
        { deviceId: 1, status: 'unknown', reason: 'timeout_ambiguous' },
        { deviceId: 2, status: 'a word of tomorrow', reason: 'none' },
      ],
    });
    expect(run).toMatchObject({ id: '41', source: { kind: 'scene', id: '8' }, status: 'unknown' });
    expect(run?.parts.map(({ outcome }) => outcome)).toEqual([
      'done',
      'offline',
      'unknown',
      'unknown',
    ]);
  });

  it('takes the members of a scene in their order from a hub that does not name them', () => {
    const old = {
      executionId: 'exec_1',
      sourceId: 'evening',
      sourceKind: 'scene',
      status: 'failed',
      stepResults: [
        {
          stepIndex: 0,
          stepType: 'action',
          status: 'failed',
          error: 'Error: timed out after 2500ms.',
        },
      ],
    };
    expect(readRun(old, ['lamp'])?.parts).toEqual([
      { target: { kind: 'endpoint', id: 'lamp' }, outcome: 'timed-out' },
    ]);
    expect(readRun(old)?.parts).toEqual([{ outcome: 'timed-out' }]);
  });

  it('reads what it can of an answer, and nothing of what is no answer', () => {
    expect(readRun(undefined)).toBeUndefined();
    expect(readRun({ status: 'completed' })).toBeUndefined();
    expect(readRuns({ history: 'none' })).toEqual([]);
    expect(
      readRuns({ history: [{ executionId: 'a' }, null, { executionId: 'b' }] }).map(({ id }) => id),
    ).toEqual(['b', 'a']);
  });

  it('says it in words, with a name for what is still there', () => {
    const words = describeRun(
      {
        id: 'x',
        source: { kind: 'scene', id: 'evening' },
        status: 'partial',
        parts: [
          { outcome: 'done', entityId: 'light.lamp' },
          { outcome: 'offline', entityId: 'fan.floor' },
          { outcome: 'timed-out', target: { kind: 'endpoint', id: 'gone' } },
        ],
      },
      (id) => ({ 'light.lamp': 'Lamp', 'fan.floor': 'Floor fan' })[id],
    );
    expect(words).toEqual({
      summary: '1 of 3 done',
      problems: ['Floor fan is offline', 'A device did not answer'],
    });
  });
});
