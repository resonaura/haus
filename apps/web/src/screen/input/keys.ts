/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { ScreenPlatform } from '../platform.js';

/** The keys that the focus of KGX understands. */
export const SCREEN_KEYS = [
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Enter',
  'Escape',
] as const;
export type ScreenKey = (typeof SCREEN_KEYS)[number];

type KeyMap = Readonly<Record<number, ScreenKey>>;

/** Codes that every remote sends. */
const REMOTE: KeyMap = {
  13: 'Enter',
  37: 'ArrowLeft',
  38: 'ArrowUp',
  39: 'ArrowRight',
  40: 'ArrowDown',
};

/**
 * What the remotes and controllers send, by the code of the key. Volume, channels, colours and
 * playing belong to the TV and are left alone. So is Samsung's long press of Back (10182), which
 * closes the app and must not be taken.
 */
export const KEY_MAPS: Readonly<Record<ScreenPlatform, KeyMap>> = {
  webos: { ...REMOTE, 461: 'Escape' },
  tizen: { ...REMOTE, 10009: 'Escape' },
  // A controller as keys: the codes of Windows.System.VirtualKey, for the pad and the left stick.
  xbox: {
    ...REMOTE,
    195: 'Enter',
    196: 'Escape',
    203: 'ArrowUp',
    204: 'ArrowDown',
    205: 'ArrowLeft',
    206: 'ArrowRight',
    211: 'ArrowUp',
    212: 'ArrowDown',
    213: 'ArrowRight',
    214: 'ArrowLeft',
  },
  browser: { ...REMOTE, 27: 'Escape' },
};

export const screenKey = (platform: ScreenPlatform, keyCode: number): ScreenKey | undefined =>
  KEY_MAPS[platform][keyCode];
