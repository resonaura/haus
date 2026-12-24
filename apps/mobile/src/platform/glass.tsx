/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/**
 * Liquid glass. iOS 26 brings the material, and `registerExpoPorts` uses it. Android can only blur,
 * so Haus bends the edge of the blurred picture itself. That takes Android 13. Older ones, and a
 * TV, whose graphics are slow, keep the blur alone.
 */
import { requireNativeView, requireOptionalNativeModule } from 'expo';
import {
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
  type ComponentRef,
  type ReactNode,
  type RefObject,
} from 'react';
import { Platform, type StyleProp, type View, type ViewStyle } from 'react-native';
import { BlurTargetView, BlurView } from 'expo-blur';
import { DEFAULT_LIQUID_GLASS_SETTINGS } from '@kgx/ir';
import {
  registerReactNativePorts,
  type NativeBackdropProps,
  type NativeBackdropSourceProps,
} from '@kgx/renderer-mobile';
import { registerExpoPorts } from '@kgx/renderer-mobile/expo';

const MAX_BLUR_PX = 25;
/** What bends has to stay recognizable. The clear glass of iOS hardly blurs either. */
const LENS_BLUR_PX = 8;

type Target = RefObject<ComponentRef<typeof View> | null>;

/** The pages that glass may show. They can cover each other, and the last one is on top. */
let targets: readonly Target[] = [];
const listeners = new Set<() => void>();
const place = (next: readonly Target[]) => {
  targets = next;
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
const topTarget = () => targets.at(-1);

function BackdropSource({ style, children }: NativeBackdropSourceProps): ReactNode {
  const view: Target = useRef(null);
  useLayoutEffect(() => {
    place([...targets, view]);
    return () => place(targets.filter((target) => target !== view));
  }, []);
  return (
    <BlurTargetView ref={view} style={style}>
      {children}
    </BlurTargetView>
  );
}

interface LensProps {
  readonly cornerRadius: number;
  readonly bevel: number;
  readonly refraction: number;
  readonly dispersion: number;
  readonly saturation: number;
  readonly style: StyleProp<ViewStyle>;
  readonly children: ReactNode;
}

/** Registers what KGX draws glass, blur and video with. Call it once, before the first screen. */
export function registerGlass(): void {
  registerExpoPorts();
  if (Platform.OS !== 'android' || Platform.isTV) return;
  if (!requireOptionalNativeModule<{ readonly bends: boolean }>('HausGlass')?.bends) return;
  const Lens = requireNativeView<LensProps>('HausGlass');
  const { edgeWidth, refractionStrength, dispersion, saturation } = DEFAULT_LIQUID_GLASS_SETTINGS;

  function Backdrop({ radius, glass, cornerRadius, dark, style }: NativeBackdropProps): ReactNode {
    const blurTarget = useSyncExternalStore(subscribe, topTarget, topTarget);
    const blur = (place: StyleProp<ViewStyle>, limit: number) => (
      <BlurView
        blurMethod="dimezisBlurViewSdk31Plus"
        blurTarget={blurTarget}
        // The number is the radius itself. It also sets a tint, which stays faint this way.
        blurReductionFactor={1}
        intensity={Math.min(limit, radius)}
        tint={dark ? 'dark' : 'light'}
        style={place}
      />
    );
    if (!glass) return blur(style, MAX_BLUR_PX);
    return (
      <Lens
        cornerRadius={cornerRadius}
        bevel={edgeWidth}
        refraction={refractionStrength}
        dispersion={dispersion}
        saturation={saturation}
        style={style}
      >
        {blur({ flex: 1 }, LENS_BLUR_PX)}
      </Lens>
    );
  }
  registerReactNativePorts({ Backdrop, BackdropSource });
}
