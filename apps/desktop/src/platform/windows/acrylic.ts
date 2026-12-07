/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { createRequire } from 'node:module';
import type { BrowserWindow } from 'electron';
import { sidebarLog } from '@haus/host/logging/logger';

type Koffi = typeof import('koffi');
type AcrylicCall = (handle: Buffer, state: 0 | 3 | 4, tint: number) => boolean;

/** Electron's native acrylic is available on Windows 11 22H2+. */
export function windowsAcrylicMode(version: string): 'electron' | 'legacy-acrylic' | 'legacy-blur' {
  const [, major = '0', , build = '0'] = version.match(/^(\d+)\.(\d+)\.(\d+)/) ?? [];
  const majorVersion = Number(major);
  const buildNumber = Number(build);
  if (majorVersion >= 10 && buildNumber >= 22621) return 'electron';
  if (majorVersion >= 10 && buildNumber >= 17134) return 'legacy-acrylic';
  return 'legacy-blur';
}

let cachedNativeCall: AcrylicCall | undefined;
let cachedCornerCall: ((handle: Buffer) => boolean) | undefined;

/** DWM rounding is a hint on Windows 11; never replace the acrylic region on Windows 10. */
export function applyWindowsRoundedCorners(
  window: Pick<BrowserWindow, 'getNativeWindowHandle'>,
  version: string,
  call?: (handle: Buffer) => boolean,
) {
  const build = Number(version.split('.')[2] ?? 0);
  if (!Number.isInteger(build) || build < 22000) return false;
  try {
    if (!call && !cachedCornerCall) {
      const koffi = createRequire(import.meta.url)('koffi') as Koffi;
      const set = koffi
        .load('dwmapi.dll')
        .func(
          'long __stdcall DwmSetWindowAttribute(void *window, uint32_t attribute, const void *value, uint32_t bytes)',
        );
      cachedCornerCall = (handle) => {
        const value = Buffer.alloc(4);
        value.writeInt32LE(2);
        return set(decodeWindowHandle(handle), 33, value, 4) === 0;
      };
    }
    return (call ?? cachedCornerCall!)(window.getNativeWindowHandle());
  } catch {
    return false;
  }
}

export function decodeWindowHandle(handle: Buffer): bigint {
  if (handle.length === 8) return handle.readBigUInt64LE();
  if (handle.length === 4) return BigInt(handle.readUInt32LE());
  throw new Error('Invalid native window handle.');
}

function nativeAcrylicCall(): AcrylicCall {
  if (cachedNativeCall) return cachedNativeCall;
  const require = createRequire(import.meta.url);
  const koffi = require('koffi') as Koffi;
  const user32 = koffi.load('user32.dll');
  const accentPolicy = koffi.struct('HausAccentPolicy', {
    accentState: 'int32_t',
    accentFlags: 'uint32_t',
    gradientColor: 'uint32_t',
    animationId: 'int32_t',
  });
  koffi.struct('HausWindowCompositionAttributeData', {
    attribute: 'int32_t',
    data: 'void *',
    size: 'size_t',
  });
  const setAttribute = user32.func(
    'int __stdcall SetWindowCompositionAttribute(void *window, HausWindowCompositionAttributeData *data)',
  );
  cachedNativeCall = (handle, state, tint) => {
    const policy = {
      accentState: state,
      accentFlags: 2,
      gradientColor: tint,
      animationId: 0,
    };
    const data = {
      attribute: 19, // WCA_ACCENT_POLICY
      data: koffi.as(policy, 'HausAccentPolicy *'),
      size: koffi.sizeof(accentPolicy),
    };
    // Electron returns bytes containing HWND, not the HWND address itself.
    return setAttribute(decodeWindowHandle(handle), data) !== 0;
  };
  return cachedNativeCall;
}

/** Remove both DWM and legacy composition behind the opaque crash recovery surface. */
export function suspendWindowsAcrylic(window: BrowserWindow): void {
  try {
    window.setBackgroundMaterial('none');
  } catch {
    /* Older Windows. */
  }
  if (windowsAcrylicMode(process.getSystemVersion()) !== 'electron') {
    try {
      nativeAcrylicCall()(window.getNativeWindowHandle(), 0, 0);
    } catch {
      /* Opaque window still covers it. */
    }
  }
}

/** Use the Electron/DWM path on supported Windows 11, with an acrylic fallback on Windows 10. */
export function applyWindowsAcrylicFallback(
  window: Pick<BrowserWindow, 'getNativeWindowHandle'> &
    Partial<Pick<BrowserWindow, 'setBackgroundMaterial'>>,
  version: string,
  call?: AcrylicCall,
  dark = true,
): boolean {
  const mode = windowsAcrylicMode(version);
  if (mode === 'electron' && window.setBackgroundMaterial) {
    try {
      window.setBackgroundMaterial('acrylic');
      return true;
    } catch {
      /* Older Electron/DWM may still need the composition path. */
    }
  }
  try {
    const state = mode === 'legacy-blur' ? 3 : 4;
    const tint = dark ? 0xcc171717 : 0xccf2f2f2;
    const apply = call ?? nativeAcrylicCall();
    const handle = window.getNativeWindowHandle();
    if (apply(handle, state, tint)) return true;
    return state === 4 && apply(handle, 3, tint);
  } catch (error) {
    sidebarLog.warn('Windows acrylic fallback unavailable', error);
    return false;
  }
}
