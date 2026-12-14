/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { describe, expect, it } from 'vitest';
import { FEATURE_CAPABILITIES, HUB_FEATURES, resolveHubProfile } from '../../src/profile.js';

describe('Hub runtime profiles (§9.1)', () => {
  it('defaults to the full Hub so existing installations keep every domain', () => {
    for (const value of [undefined, '', '  ']) {
      const profile = resolveHubProfile(value);
      expect(profile.name).toBe('full');
      expect([...profile.features].sort()).toEqual([...HUB_FEATURES].sort());
      expect(profile.disabled).toEqual([]);
    }
  });

  it('mounts no optional feature in the core profile', () => {
    const profile = resolveHubProfile('core');
    expect(profile.features.size).toBe(0);
    expect(profile.disabled).toEqual(
      expect.arrayContaining(['camera.live', 'camera.recording', 'integration.kitsune.full']),
    );
    expect(profile.disabled).not.toContain('hub.core');
  });

  it('composes profiles and features and pulls in what a feature requires', () => {
    expect([...resolveHubProfile('smart-home,media').features].sort()).toEqual([
      'media',
      'smart-home',
    ]);
    expect([...resolveHubProfile('core+ai').features].sort()).toEqual([
      'ai',
      'camera',
      'nvr',
      'smart-home',
    ]);
    expect([...resolveHubProfile('kitsune').features].sort()).toEqual(['kitsune', 'smart-home']);
    expect([...resolveHubProfile('NVR Cluster').features].sort()).toEqual([
      'camera',
      'cluster',
      'nvr',
      'smart-home',
    ]);
  });

  it('reports exactly the capabilities of the features left out', () => {
    const profile = resolveHubProfile('camera');
    expect([...profile.features].sort()).toEqual(['camera', 'nvr', 'smart-home']);
    expect(profile.disabled).toContain('camera.ai');
    expect(profile.disabled).not.toContain('camera.recording');
    expect(profile.disabled).not.toContain('camera.live');
    const all = Object.values(FEATURE_CAPABILITIES).flat();
    expect(new Set(all).size).toBe(all.length);
  });

  it('rejects unknown names instead of silently changing the composition', () => {
    expect(() => resolveHubProfile('full,camras')).toThrow('unknown_hub_profile:camras');
  });
});
