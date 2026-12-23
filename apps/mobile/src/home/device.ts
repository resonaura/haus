/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useEffect, useLayoutEffect, useMemo, useState } from 'react';
import { AppState, useColorScheme, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { NativeAdaptiveSource, nativePortal, REACT_NATIVE_HOST } from '@kgx/renderer-mobile';

/** What every screen needs from the device: size, safe areas, keyboard, text size, colours. */
export function useDevice() {
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const [adaptive] = useState(() => {
    const source = new NativeAdaptiveSource();
    // Known from the start, so the first screen is not drawn under the status bar.
    source.setSafeArea(insets);
    return source;
  });
  const systemTheme = useColorScheme() === 'light' ? ('light' as const) : ('dark' as const);
  useLayoutEffect(() => adaptive.setSafeArea(insets), [adaptive, insets]);
  return useMemo(
    () => ({
      host: REACT_NATIVE_HOST,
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
