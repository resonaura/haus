/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { describe, expect, it, vi } from 'vitest';
import type { HausDevice } from '@haus/core';
import { StandaloneHomeService } from '../../../src/home/home.service.js';
import type { LivePublishOptions, LiveService } from '../../../src/live/types.js';

function makeMultiAttrDevice(id = 'dev_multi_1', epId = 'ep_multi_1'): HausDevice {
  return {
    id,
    name: 'Studio RGBW Bar',
    category: 'lighting',
    availability: 'online',
    connectivity: { protocol: 'virtual' },
    roomId: 'studio',
    source: { instanceId: 'govee-1', externalId: id },
    endpoints: [
      {
        id: epId,
        name: 'Studio RGBW Bar',
        readings: {},
        capabilities: [
          { id: 'on_off', kind: 'binary', readable: true, operations: ['turn_on', 'turn_off'] },
          { id: 'brightness', kind: 'percentage', readable: true, operations: ['set'] },
        ],
      },
    ],
  };
}

describe('Phase 77 Hub Field-Level Delta Sync, Replay & Shared Scheduler Integration', () => {
  it('emits delta-only stateChanges + stateDeltas, suppresses unchanged polls, and supports gap replay', async () => {
    const published: Array<{ topic: string; options?: LivePublishOptions }> = [];
    const liveMock: LiveService = {
      publish: vi.fn((topic: string, options?: LivePublishOptions) => {
        published.push({ topic, options });
      }),
      getState: vi.fn((topic = 'home') => ({
        protocol: 1,
        instance: '22222222-2222-4222-8222-222222222222',
        sequence: 1,
        topic,
        revision: '0',
        connected: true,
      })),
      setConnected: vi.fn(),
      setRevision: vi.fn(),
      setSourcesProvider: vi.fn(),
      authorize: vi.fn(() => true),
      addClient: vi.fn(),
      removeClient: vi.fn(),
      getClientCount: vi.fn(() => 1),
    };

    const home = new StandaloneHomeService(liveMock);
    try {
      home.registerDevice(makeMultiAttrDevice());
      await home.updateEndpointState('ep_multi_1', {
        state: 'on',
        on_off: true,
        brightness: 180,
        color_temp_kelvin: 3200,
        power_w: 11.4,
        firmware: '1.0.9',
      });
      await Promise.resolve();
      const firstCount = published.length;
      expect(firstCount).toBeGreaterThan(0);

      // Re-reporting identical state must emit ZERO live WebSocket frames!
      await home.updateEndpointState('ep_multi_1', {
        state: 'on',
        on_off: true,
        brightness: 180,
        color_temp_kelvin: 3200,
        power_w: 11.4,
      });
      await Promise.resolve();
      expect(published.length).toBe(firstCount);

      // Updating ONLY brightness emits ONLY `brightness` (not unrelated firmware/color_temp_kelvin!).
      published.length = 0;
      await home.updateEndpointState('ep_multi_1', { brightness: 92 });
      await Promise.resolve();
      expect(published).toHaveLength(1);
      const frame = published[0]!;
      expect(frame.options?.stateChanges?.ep_multi_1).toEqual({ brightness: 92 });
      expect(frame.options?.stateDeltas?.ep_multi_1?.changed).toEqual({ brightness: 92 });
      expect(frame.options?.stateDeltas?.ep_multi_1?.rev).toBe(2);
      expect(frame.options?.homeRevision).toBe(2);

      // Replay since revision 1 returns the exact missed delta without full snapshot reload!
      const replay = home.network.getSyncReplay(1);
      expect(replay.mode).toBe('delta');
      expect(replay.deltas).toHaveLength(1);
      expect(replay.deltas[0]?.changed).toEqual({ brightness: 92 });

      // Scheduler & recovery instances exist cleanly on StandaloneHomeService without separate intervals.
      expect(home.network.recovery.isLanReady()).toBe(false);
      home.network.recovery.beginConnect();
      home.network.recovery.onIpAcquired(true);
      expect(home.network.recovery.isLanReady()).toBe(true);
      expect(home.network.getSyncMetrics().byteSavingsRatio).toBeGreaterThan(0);
    } finally {
      await home.onModuleDestroy();
    }
  });
});
