/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  protocol: {
    registerSchemesAsPrivileged: vi.fn(),
    handle: vi.fn(),
    unhandle: vi.fn(),
  },
  clipboard: { readText: vi.fn(), writeText: vi.fn() },
  dialog: { showOpenDialog: vi.fn() },
  Menu: { buildFromTemplate: vi.fn() },
  shell: { openExternal: vi.fn() },
  TouchBar: class {},
}));

import { isInAppNavigation, isSafeExternalUrl } from './host-platform.js';
import { validateHausMediaRequestUrl } from './media-protocol.js';

describe('validateHausMediaRequestUrl', () => {
  it('accepts valid live HLS streams, recordings, original recordings, and thumbnails', () => {
    expect(validateHausMediaRequestUrl('haus-media://streams/camera.front_door/index.m3u8')).toBe(
      'haus-media://streams/camera.front_door/index.m3u8',
    );
    expect(validateHausMediaRequestUrl('haus-media://streams/camera.front_door/seg-001.ts')).toBe(
      'haus-media://streams/camera.front_door/seg-001.ts',
    );
    expect(
      validateHausMediaRequestUrl(
        'haus-media://recordings/00000000-0000-0000-0000-000000000001/video',
      ),
    ).toBe('haus-media://recordings/00000000-0000-0000-0000-000000000001/video');
    expect(
      validateHausMediaRequestUrl(
        'haus-media://recordings/00000000-0000-0000-0000-000000000001/video?original=1',
      ),
    ).toBe(
      'haus-media://recordings/00000000-0000-0000-0000-000000000001/video?format=1&original=1',
    );
    expect(
      validateHausMediaRequestUrl(
        'haus-media://recordings/00000000-0000-0000-0000-000000000001/thumbnail',
      ),
    ).toBe('haus-media://recordings/00000000-0000-0000-0000-000000000001/thumbnail');
  });

  it('rejects path traversal, arbitrary schemes, unknown hosts, and malformed IDs', () => {
    expect(
      validateHausMediaRequestUrl('https://evil.example/streams/camera.a/index.m3u8'),
    ).toBeNull();
    expect(
      validateHausMediaRequestUrl('haus-media://streams/camera.a/../../etc/passwd'),
    ).toBeNull();
    expect(validateHausMediaRequestUrl('haus-media://streams/light.lamp/index.m3u8')).toBeNull();
    expect(validateHausMediaRequestUrl('haus-media://recordings/not-a-uuid/video')).toBeNull();
    expect(
      validateHausMediaRequestUrl(
        'haus-media://recordings/00000000-0000-0000-0000-000000000001/secret',
      ),
    ).toBeNull();
  });
});

describe('isSafeExternalUrl', () => {
  it('allows only http and https external URLs', () => {
    expect(isSafeExternalUrl('https://haus.local:8123')).toBe(true);
    expect(isSafeExternalUrl('http://192.168.1.10:4141')).toBe(true);
    expect(isSafeExternalUrl('file:///etc/passwd')).toBe(false);
    expect(isSafeExternalUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeExternalUrl('data:text/html,hi')).toBe(false);
  });
});

describe('isInAppNavigation', () => {
  const dev = 'http://localhost:5173/';

  it('allows packaged pages and the exact dev-server origin', () => {
    expect(isInAppNavigation('file:///app/renderer/index.html')).toBe(true);
    expect(isInAppNavigation('http://localhost:5173/settings?x=1', dev)).toBe(true);
  });

  it('rejects origins that merely start with the dev-server origin', () => {
    expect(isInAppNavigation('http://localhost:51730/', dev)).toBe(false);
    expect(isInAppNavigation('http://localhost:5173.evil.test/', dev)).toBe(false);
    expect(isInAppNavigation('http://localhost:5173@evil.test/', dev)).toBe(false);
  });

  it('rejects everything else, including without a dev server', () => {
    expect(isInAppNavigation('https://example.org/')).toBe(false);
    expect(isInAppNavigation('http://localhost:5173/')).toBe(false);
    expect(isInAppNavigation('https://example.org/', 'not a url')).toBe(false);
    expect(isInAppNavigation('not a url', dev)).toBe(false);
  });
});
