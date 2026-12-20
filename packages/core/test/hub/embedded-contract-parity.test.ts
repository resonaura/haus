/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/**
 * Contract, route, capacity, and binary rule-graph parity check between TypeScript
 * (`packages/core/src/hub/{operations,rule-graph}.ts`) and the C++23 embedded runtime
 * (`packages/native/include/haus/{automation.h,api/policy.hpp,api/graph.hpp}`).
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  COMPACT_RULE_CHUNK_BYTES,
  COMPACT_RULE_MAX_CONDITIONS,
  COMPACT_RULE_MAX_STEPS,
  COMPACT_RULE_MAX_TRIGGERS,
  decodeCompactRuleGraph,
  encodeCompactRuleGraph,
} from '../../src/hub/rule-graph.js';

const repoRoot = resolve(import.meta.dirname, '../../../..');
const readRepo = (rel: string) => readFileSync(resolve(repoRoot, rel), 'utf8');

describe('embedded contract and compact rule-graph parity (A17)', () => {
  it('matches native C++ compact automation capacity constants exactly', () => {
    const autoH = readRepo('packages/native/include/haus/automation.h');
    const graphHpp = readRepo('packages/native/include/haus/api/graph.hpp');

    const numMacro = (src: string, name: string) => {
      const m = new RegExp(`#define\\s+${name}\\s+(\\d+)U`).exec(src);
      expect(m, `macro ${name} missing`).not.toBeNull();
      return Number(m![1]);
    };

    expect(COMPACT_RULE_MAX_TRIGGERS).toBe(numMacro(autoH, 'HAUS_MAX_TRIGGERS_PER_RULE'));
    expect(COMPACT_RULE_MAX_CONDITIONS).toBe(numMacro(autoH, 'HAUS_MAX_CONDS_PER_RULE'));
    expect(COMPACT_RULE_MAX_STEPS).toBe(numMacro(autoH, 'HAUS_MAX_STEPS_PER_RULE'));

    const chunkMatch = /kGraphChunk\s*=\s*(\d+)U/.exec(graphHpp);
    expect(chunkMatch).not.toBeNull();
    expect(COMPACT_RULE_CHUNK_BYTES).toBe(Number(chunkMatch![1]));
  });

  it('keeps embedded route allowlist aligned with native policy.hpp routes', () => {
    const opsTs = readRepo('packages/core/src/hub/operations.ts');
    const policyHpp = readRepo('packages/native/include/haus/api/policy.hpp');
    const routeMatch = /const route =\s*\n?\s*(\/\^\\\/api\\\/[\s\S]*?\/);/.exec(opsTs);
    expect(routeMatch).not.toBeNull();
    const routeRe = new RegExp(routeMatch![1].slice(1, -1));

    const requiredRoutes = [
      '/api/status',
      '/api/availability',
      '/api/diagnostics',
      '/api/preferences',
      '/api/capabilities',
      '/api/states',
      '/api/devices',
      '/api/devices/1/command',
      '/api/endpoints',
      '/api/rooms',
      '/api/rooms/living-room',
      '/api/groups',
      '/api/scenes',
      '/api/scenes/1/activate',
      '/api/automations',
      '/api/automations/haus_rule-01',
      '/api/automations/haus_rule-01/cancel',
      '/api/automations/history',
      '/api/automations/events',
      '/api/schedules',
      '/api/actions',
      '/api/actions/1/cancel',
      '/api/actions/scenes/1/cancel',
      '/api/sync/heads',
      '/api/sync/changes',
      '/api/sync/snapshot',
      '/api/integrations/mqtt',
      '/api/commissioning/hap',
      '/api/commissioning/matter',
      '/api/commissioning/requests',
    ];
    for (const r of requiredRoutes) {
      expect(routeRe.test(r), `operations.ts route regex must allow ${r}`).toBe(true);
    }

    for (const policyLiteral of [
      '"/api/automations/history"',
      '"/api/automations/events"',
      '"/api/auth/pq/offer"',
      '"/api/auth/pq/complete"',
      '"/api/actions"',
      '"/api/sync/snapshot"',
    ]) {
      expect(policyHpp).toContain(policyLiteral);
    }
  });

  it('round-trips canonical HR\\x01 graphs across triggers, AND/OR/NOT conditions, delays, inline conditions, and actions', () => {
    const complexRule = {
      id: 'haus_evening_scene',
      name: 'Evening Comfort',
      enabled: true,
      mode: 'restart',
      triggers: [
        { type: 'state', endpointId: '1', from: 'off', to: 'on' },
        { type: 'time', at: '19:30' },
        { type: 'event', eventType: 'event:42', endpointId: '2' },
      ],
      conditions: [
        {
          type: 'or',
          conditions: [
            { type: 'state', endpointId: '2', property: 'brightness', operator: '>=', value: 120 },
            {
              type: 'not',
              conditions: [
                { type: 'state', endpointId: '3', property: 'on_off', operator: '==', value: 'on' },
              ],
            },
            { type: 'time', after: '18:00', before: '23:30', weekdays: [1, 2, 3, 4, 5] },
          ],
        },
      ],
      actions: [
        { type: 'delay', durationMs: 2500 },
        {
          type: 'condition',
          condition: {
            type: 'state',
            endpointId: '1',
            property: 'on_off',
            operator: '==',
            value: 'on',
          },
        },
        { type: 'action', action: { kind: 'activate_scene', payload: { sceneId: '7' } } },
      ],
    };

    const wire = encodeCompactRuleGraph(complexRule.id, complexRule);
    expect(typeof wire.g0).toBe('string');
    expect((wire.g0 as string).startsWith('4852010101000000')).toBe(true); // "HR\x01", enabled=1, wire rule_id=1
    const decoded = decodeCompactRuleGraph(wire);
    expect(decoded).toEqual(complexRule);

    // Brightness action + De Morgan not([a, b]) === !a && !b
    const briRule = {
      id: '15',
      name: 'Dim Lamp',
      enabled: true,
      mode: 'queued',
      triggers: [{ type: 'state', endpointId: '1', to: 'on' }],
      conditions: [
        {
          type: 'not',
          conditions: [
            { type: 'state', endpointId: '2', property: 'on_off', operator: '==', value: 'on' },
            { type: 'state', endpointId: '3', property: 'brightness', operator: '>', value: 200 },
          ],
        },
      ],
      actions: [
        {
          type: 'action',
          action: {
            kind: 'device_command',
            payload: {
              endpointId: '2',
              capability: 'on_off',
              command: 'turn_on',
              parameters: { brightness: 180 },
            },
          },
        },
      ],
    };
    const briWire = encodeCompactRuleGraph(15, briRule);
    const briDecoded = decodeCompactRuleGraph(briWire);
    expect(briDecoded).toMatchObject({
      id: '15',
      mode: 'queued',
      conditions: [
        {
          type: 'not',
          conditions: [
            { type: 'state', endpointId: '2', property: 'on_off', operator: '==', value: 'on' },
          ],
        },
        {
          type: 'not',
          conditions: [
            { type: 'state', endpointId: '3', property: 'brightness', operator: '>', value: 200 },
          ],
        },
      ],
      actions: briRule.actions,
    });
  });

  it('explicitly rejects non-representable NestJS semantics rather than silently approximating', () => {
    const base = {
      id: '10',
      enabled: true,
      mode: 'single',
      triggers: [{ type: 'state', endpointId: '1', to: 'on' }],
      conditions: [],
      actions: [{ type: 'action', action: { kind: 'activate_scene', payload: { sceneId: '1' } } }],
    };

    const unsupportedCases: Record<string, unknown>[] = [
      // Crossing midnight window has different semantics in NestJS (AND -> always false) vs native wrap
      { ...base, conditions: [{ type: 'time', after: '22:00', before: '06:00' }] },
      // Empty time condition
      { ...base, conditions: [{ type: 'time' }] },
      // Parallel mode unsupported on compact
      { ...base, mode: 'parallel' },
      // Mixed DNF (AND inside OR)
      {
        ...base,
        conditions: [
          {
            type: 'or',
            conditions: [
              {
                type: 'and',
                conditions: [
                  {
                    type: 'state',
                    endpointId: '1',
                    property: 'on_off',
                    operator: '==',
                    value: 'on',
                  },
                ],
              },
            ],
          },
        ],
      },
      // Two action steps (async admission != completion)
      { ...base, actions: [...base.actions, ...base.actions] },
      // Action followed by delay
      { ...base, actions: [...base.actions, { type: 'delay', durationMs: 1000 }] },
      // forDurationSeconds trigger unsupported
      { ...base, triggers: [{ type: 'state', endpointId: '1', to: 'on', forDurationSeconds: 10 }] },
      // Sun / cron time trigger unsupported
      { ...base, triggers: [{ type: 'time', sun: 'sunset' }] },
      // Explicit before: "00:00" and empty after: "00:00" time semantics
      { ...base, conditions: [{ type: 'time', before: '00:00' }] },
      { ...base, conditions: [{ type: 'time', after: '00:00' }] },
      // Nested empty OR must not silently flip to always-true
      { ...base, conditions: [{ type: 'or', conditions: [{ type: 'or', conditions: [] }] }] },
      // Extra ignored parameters on set_brightness must be rejected
      {
        ...base,
        actions: [
          {
            type: 'action',
            action: {
              kind: 'device_command',
              payload: {
                endpointId: '1',
                command: 'set_brightness',
                parameters: { brightness: 100, transition: 5 },
              },
            },
          },
        ],
      },
      // Notification action unsupported on compact
      {
        ...base,
        actions: [
          {
            type: 'action',
            action: { kind: 'send_notification', payload: { title: 'Hi', message: 'World' } },
          },
        ],
      },
    ];

    for (const c of unsupportedCases) {
      expect(() => encodeCompactRuleGraph(10, c)).toThrow(/unsupported_automation/);
    }
    // Discontiguous or non-hex graph chunks must be rejected on decode
    expect(() => decodeCompactRuleGraph({ id: '1', g0: '48520101', g2: '01000000' })).toThrow(
      /invalid_embedded_rule/,
    );
    expect(() => decodeCompactRuleGraph({ id: '1', g0: '4852ZZ01' })).toThrow(
      /invalid_embedded_rule/,
    );
  });
});
