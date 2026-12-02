/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { prepareMacDevAppBundle, readPlistValue } from '../scripts/dev/bundle.ts';
import {
  buildLinkedDesktopPackages,
  DESKTOP_LINKED_PACKAGES_TURBO_ARGS,
} from '../scripts/dev/launcher.ts';

const desktopRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

describe('Unified desktop dev pipeline and macOS app bundle branding', () => {
  it('targets all linked workspace packages of @haus/desktop and honors idempotency guard', () => {
    expect(DESKTOP_LINKED_PACKAGES_TURBO_ARGS).toEqual([
      'run',
      'build',
      '--filter=@haus/desktop^...',
      '--filter=!@gpuix/native',
    ]);
    expect(() =>
      buildLinkedDesktopPackages(resolve(desktopRoot, '../..'), {
        ...process.env,
        HAUS_DEV_DEPS_BUILT: '1',
      }),
    ).not.toThrow();
  });

  it.skipIf(process.platform !== 'darwin')(
    'stages a branded macOS Haus.app bundle for GPUIX dev and reuses it when fresh',
    async () => {
      const cacheRoot = await mkdtemp(join(tmpdir(), 'haus-dev-bundle-test-'));
      try {
        const first = await prepareMacDevAppBundle({
          desktopRoot,
          cacheRoot,
          registerWithLaunchServices: false,
          target: {
            kind: 'gpui',
            sourceBinaryPath: process.execPath,
          },
        });
        expect(first.refreshed).toBe(true);
        expect(first.bundleIdentifier).toBe('app.haus.desktop.gpui.dev');
        expect(first.wrapperPath.endsWith('-gpui/Haus.app')).toBe(true);

        const plistPath = join(first.wrapperPath, 'Contents/Info.plist');
        expect(readPlistValue(plistPath, 'CFBundleName')).toBe('Haus');
        expect(readPlistValue(plistPath, 'CFBundleDisplayName')).toBe('Haus');
        expect(readPlistValue(plistPath, 'CFBundleExecutable')).toBe('Haus');
        expect(readPlistValue(plistPath, 'CFBundleIdentifier')).toBe('app.haus.desktop.gpui.dev');
        expect(readPlistValue(plistPath, 'CFBundleIconFile')).toBe('haus');

        const [execStat, iconStat, sourceIconStat] = await Promise.all([
          stat(first.executablePath),
          stat(join(first.wrapperPath, 'Contents/Resources/haus.icns')),
          stat(join(desktopRoot, 'build/icon.icns')),
        ]);
        expect(execStat.isFile()).toBe(true);
        expect(iconStat.size).toBe(sourceIconStat.size);

        const second = await prepareMacDevAppBundle({
          desktopRoot,
          cacheRoot,
          registerWithLaunchServices: false,
          target: {
            kind: 'gpui',
            sourceBinaryPath: process.execPath,
          },
        });
        expect(second.refreshed).toBe(false);
        expect(second.executablePath).toBe(first.executablePath);
      } finally {
        await rm(cacheRoot, { recursive: true, force: true });
      }
    },
  );
});
