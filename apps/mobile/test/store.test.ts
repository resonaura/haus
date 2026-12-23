/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { describe, expect, it, vi } from 'vitest';
import { MemoryStringStore, createStoreOpener } from '../src/storage/store';

describe('native store opener', () => {
  it('never loads the native module when the binary lacks it, and warns once', () => {
    const openNative = vi.fn(() => {
      throw new Error('Failed to get NitroModules');
    });
    const warn = vi.fn();
    const open = createStoreOpener<{ id: string }>({ available: () => false, openNative, warn });

    const first = open({ id: 'haptics' });
    const second = open({ id: 'cache' });
    first.set('preferences', 'saved');

    expect(first.getString('preferences')).toBe('saved');
    expect(second.getString('preferences')).toBeUndefined();
    expect(first.remove('preferences')).toBe(true);
    expect(first.getString('preferences')).toBeUndefined();
    expect(openNative).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('passes options to native storage when it exists', () => {
    const native = new MemoryStringStore();
    const openNative = vi.fn(() => native);
    const warn = vi.fn();
    const open = createStoreOpener<{ id: string }>({ available: () => true, openNative, warn });

    expect(open({ id: 'cache' })).toBe(native);
    expect(openNative).toHaveBeenCalledWith({ id: 'cache' });
    expect(warn).not.toHaveBeenCalled();
  });

  it('does not hide a failure of a present native module', () => {
    const open = createStoreOpener<{ id: string }>({
      available: () => true,
      openNative: () => {
        throw new Error('damaged store');
      },
      warn: vi.fn(),
    });

    expect(() => open({ id: 'cache' })).toThrow('damaged store');
  });
});
