/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/** Whose screen this is. A browser on a wall or a desk is `browser`. */
export type ScreenPlatform = 'webos' | 'tizen' | 'xbox' | 'browser';

const NAMES: Readonly<Record<ScreenPlatform, string>> = {
  webos: 'Haus on an LG TV',
  tizen: 'Haus on a Samsung TV',
  xbox: 'Haus on an Xbox',
  browser: 'Haus on a screen',
};

/** What the hub calls this screen in its list of clients. */
export const screenName = (platform: ScreenPlatform): string => NAMES[platform];

/** The browser says whose it is: LG writes `Web0S` with a zero. */
export function screenPlatform(userAgent: string): ScreenPlatform {
  if (/Web0S|webOS\.TV/i.test(userAgent)) return 'webos';
  if (/Tizen/i.test(userAgent)) return 'tizen';
  if (/Xbox/i.test(userAgent)) return 'xbox';
  return 'browser';
}

interface TizenApplication {
  readonly application?: { getCurrentApplication(): { exit(): void } };
}

/**
 * Closes the app. Only a page of the package can do that: a page of the hub has no functions of
 * the TV on Tizen, so it goes back to the package first.
 */
export function closeScreen(platform: ScreenPlatform, scope: Window = window): void {
  if (platform === 'tizen') {
    const tizen: TizenApplication | undefined = Reflect.get(scope, 'tizen');
    tizen?.application?.getCurrentApplication().exit();
    return;
  }
  scope.close();
}
