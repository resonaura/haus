/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { describe, expect, it } from 'vitest';
import { NativeCoreBridge } from '../../src/platform/native.js';

describe('Hub NativeCoreBridge (Node-API)', () => {
  it('loads the compiled C++23 native addon and encodes binary state deltas + adaptive polls', () => {
    const bridge = new NativeCoreBridge({ maxEndpoints: 512, maxPolls: 512 });
    try {
      expect(bridge.isLoaded()).toBe(true);
      const delta = bridge.recordStatePatch('ep-living-light', { on: true, brightness: 180 }, 5000);
      expect(delta).toBeInstanceOf(Uint8Array);
      expect(delta?.byteLength ?? 0).toBeGreaterThan(0);

      // Identical state is skipped by the C++23 state cache.
      expect(bridge.recordStatePatch('ep-living-light', { on: true, brightness: 180 }, 5100)).toBeNull();

      bridge.notifyCommand('ep-living-light', 5200);
      expect(bridge.collectDueEndpointIds(5800)).toContain('ep-living-light');

      expect(bridge.classifyCameraAdvert('_rtsp._tcp.local')).not.toBe(0);
      expect(bridge.classifyCameraAdvert('_hap._tcp.local', '', '5')).toBe(0);

      const snap = bridge.snapshot();
      expect(snap.loaded).toBe(true);
      expect(snap.abiVersion).toBe(1);
      expect(snap.stateStats?.deltaPacketsEmitted).toBe(1);
      expect(snap.stateStats?.skippedUnchanged).toBeGreaterThanOrEqual(2);
    } finally {
      bridge.dispose();
    }
    expect(bridge.isLoaded()).toBe(false);
  });
});
