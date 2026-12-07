/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { describe, it, expect } from 'vitest';
import { applyNotificationUpdate, homeNotifications } from '@haus/core/transport';
import type { HassEntity } from './types';
describe('live home notification feed', () => {
  it('reconciles full notification sets, updates and removals without duplicates', () => {
    const first = applyNotificationUpdate([], {
      type: 'current',
      notifications: { one: { notification_id: 'one', message: 'Hello' } },
    });
    const updated = applyNotificationUpdate(first, {
      type: 'updated',
      notifications: { one: { notification_id: 'one', message: 'Updated' } },
    });
    expect(updated).toHaveLength(1);
    expect(updated[0].message).toBe('Updated');
    expect(
      applyNotificationUpdate(updated, {
        type: 'removed',
        notifications: { one: { notification_id: 'one' } },
      }),
    ).toEqual([]);
  });
  it('combines updates and translated repairs, ignoring dismissed issues and the skipped release only', () => {
    const state = (id: string, skipped?: string): HassEntity => ({
      entity_id: id,
      state: 'on',
      last_changed: '',
      attributes: {
        friendly_name: 'Core',
        installed_version: '1',
        latest_version: '3',
        skipped_version: skipped,
      },
    });
    const notices = homeNotifications(
      [state('update.core', '2'), state('update.skipped', '3')],
      [],
      [
        {
          domain: 'test',
          issue_id: 'missing',
          translation_key: 'missing',
          translation_placeholders: { name: 'Camera' },
          severity: 'critical',
        },
        { domain: 'ignored', issue_id: 'old', ignored: true },
      ],
      { 'component.test.issues.missing.title': '{name} needs attention' },
    );
    expect(notices.map((notice) => notice.id)).toEqual(['repair:test:missing', 'update.core']);
    expect(notices[0].title).toBe('Camera needs attention');
  });

  it('preserves verbatim integration names for repair notices instead of re-casing slugs', () => {
    const withTitle = homeNotifications(
      [],
      [],
      [{ domain: 'apple_tv', issue_id: 'entry_1', severity: 'error' }],
      { 'component.apple_tv.title': 'Apple TV' },
    );
    expect(withTitle[0]?.title).toBe('Apple TV needs attention');

    const withoutTitle = homeNotifications(
      [],
      [],
      [{ domain: 'apple_tv', issue_id: 'entry_2', severity: 'warning' }],
      {},
    );
    expect(withoutTitle[0]?.title).toBe('apple_tv needs attention');
    expect(withoutTitle[0]?.title).not.toContain('Apple Tv');
  });
});
