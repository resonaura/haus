/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useEffect, useLayoutEffect, useMemo, useState } from 'react';
import { AppState, Platform, useColorScheme, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets, type EdgeInsets } from 'react-native-safe-area-context';
import { NativeAdaptiveSource, nativePortal } from '@kgx/renderer-mobile';
import { MOBILE_HOST } from '../platform/glass';

/** The bar of tabs may dip 12 points below the safe area, as on an iPhone. Android's own bar is there. */
const BAR_DIP = 12;
const GAP = 4;
const deviceInsets = ({ top, right, bottom, left }: EdgeInsets) => ({
  top,
  right,
  bottom: Platform.OS === 'android' && bottom > 0 ? bottom + BAR_DIP + GAP : bottom,
  left,
});

/** What every screen needs from the device: size, safe areas, keyboard, text size, colours. */
export function useDevice() {
  const { width, height } = useWindowDimensions();
  const safeArea = useSafeAreaInsets();
  const insets = useMemo(() => deviceInsets(safeArea), [safeArea]);
  const [adaptive] = useState(() => {
    const source = new NativeAdaptiveSource();
    // Known from the start, so the first screen is not drawn under the status bar.
    source.setSafeArea(insets);
    return source;
  });
  // It listens only while a screen does. A keyboard that closes between two screens would stay
  // open for it, and the bar of tabs hidden.
  useEffect(() => adaptive.subscribe(() => undefined), [adaptive]);
  const systemTheme = useColorScheme() === 'light' ? ('light' as const) : ('dark' as const);
  useLayoutEffect(() => adaptive.setSafeArea(insets), [adaptive, insets]);
  return useMemo(
    () => ({
      host: MOBILE_HOST,
      portal: nativePortal,
      adaptive,
      viewportSize: { width, height },
      systemTheme,
    }),
    [adaptive, height, systemTheme, width],
  );
}

export type Device = ReturnType<typeof useDevice>;

/** The home rests while nobody can see it. */
export function useForeground(runtime: { setActive(active: boolean): void }): void {
  useEffect(() => {
    // iOS is 'inactive' under a notification or the app switcher, and the home stays in view.
    const follow = (state: string | null | undefined) => runtime.setActive(state !== 'background');
    follow(AppState.currentState);
    const subscription = AppState.addEventListener('change', follow);
    return () => subscription.remove();
  }, [runtime]);
}
