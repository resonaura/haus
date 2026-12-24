/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/**
 * Liquid glass, blur that grows, and lists that fade at their ends. iOS 26 brings the glass, and
 * `registerExpoPorts` uses it. The rest comes from the module `haus-glass`. A TV, whose graphics
 * are slow, keeps the plain blur.
 */
import { requireNativeView, requireOptionalNativeModule } from 'expo';
import {
  Children,
  createContext,
  use,
  useLayoutEffect,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import { Platform, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { isLiquidGlassAvailable } from 'expo-glass-effect';
import {
  resolveColorToSrgb,
  resolveScrollShadowEdges,
  type HostBoxProps,
  type HostProgressiveBlurProps,
  type HostScrollViewProps,
  type RenderContext,
} from '@kgx/host';
import { DEFAULT_LIQUID_GLASS_SETTINGS, normalizeMaterialIR } from '@kgx/ir';
import {
  REACT_NATIVE_HOST,
  registerReactNativePorts,
  type NativeBackdropProps,
  type NativeBackdropSourceProps,
} from '@kgx/renderer-mobile';
import { registerExpoPorts } from '@kgx/renderer-mobile/expo';

const android = Platform.OS === 'android';
/** What bends has to stay recognizable. The clear glass of iOS hardly blurs either. */
const LENS_BLUR_PX = 6;

const module = requireOptionalNativeModule<{ readonly blurs: boolean }>('HausGlass');
const blurs = Boolean(module?.blurs) && !Platform.isTV;

interface FadeProps {
  readonly size: number;
  readonly atStart: boolean;
  readonly atEnd: boolean;
  readonly style: StyleProp<ViewStyle>;
}
interface ProgressiveProps {
  readonly sigma: number;
  readonly start: number;
  readonly fromTop: boolean;
  /** iOS blurs with a material, which is a light one or a dark one. */
  readonly dark?: boolean;
  readonly style: StyleProp<ViewStyle>;
}
interface BackdropProps {
  readonly sigma: number;
  readonly cornerRadius?: number;
  readonly bevel?: number;
  readonly refraction?: number;
  readonly dispersion?: number;
  readonly saturation?: number;
  readonly style: StyleProp<ViewStyle>;
}
const Fade = module && requireNativeView<FadeProps>('HausGlass', 'HausFadeView');
const Progressive =
  module && blurs ? requireNativeView<ProgressiveProps>('HausGlass', 'HausProgressiveView') : null;

/** Android blurs a picture of the page, so there has to be one, and the blur has to be beside it. */
const InsidePage = createContext(false);
let pages = 0;
const listeners = new Set<() => void>();
const count = (change: number) => {
  pages += change;
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
const hasPage = () => !android || pages > 0;

function ProgressiveBlur({
  props,
  context,
}: {
  readonly props: HostProgressiveBlurProps;
  readonly context: RenderContext;
}): ReactNode {
  const inside = use(InsidePage);
  const found = useSyncExternalStore(subscribe, hasPage, hasPage);
  if (!Progressive || !found || (android && inside) || context.viewport.reducedTransparency)
    return REACT_NATIVE_HOST.renderProgressiveBlur?.(props, context);
  return REACT_NATIVE_HOST.renderBox?.(
    {
      ariaHidden: true,
      style: { ...props.style, pointerEvents: 'none' },
      children: (
        <Progressive
          sigma={props.maxRadius}
          start={Math.max(0, Math.min(1, props.start))}
          fromTop={props.edge === 'top'}
          {...(android ? {} : { dark: context.theme.mode === 'dark' })}
          style={StyleSheet.absoluteFill}
        />
      ),
    },
    context,
  );
}

/** KGX leaves the ends of a list as they are on a phone. */
function withFade(props: HostScrollViewProps): HostScrollViewProps {
  const { shadowSizePx: size = 0, orientation = 'vertical', children } = props;
  if (!Fade || size <= 0) return props;
  const { start, end } = resolveScrollShadowEdges(orientation, props.edges);
  const fade = (
    <Fade
      key="fade"
      size={size}
      atStart={start}
      atEnd={end}
      style={{ position: 'absolute', width: 0, height: 0 }}
    />
  );
  // A list of one child is laid out in another way than a list of two, so the fade is not counted.
  if (Children.count(children) > 1)
    return { ...props, children: [...Children.toArray(children), fade] };
  return {
    ...props,
    children: (
      <>
        {children}
        {fade}
      </>
    ),
  };
}

/**
 * KGX colours glass behind what is blurred, where it only darkens the picture. In a browser the
 * colour lies on top. The glass of iOS has a colour of its own and needs no other.
 */
function withTintOnTop(props: HostBoxProps, context: RenderContext): HostBoxProps {
  const material = normalizeMaterialIR(props.style?.material);
  const [lens, ...others] = material?.kind === 'shader' ? material.passes : [];
  if (Platform.isTV || context.viewport.reducedTransparency || !lens) return props;
  if (material?.kind !== 'shader' || !material.backdrop?.blurRadius) return props;
  const { tintColor, tintOpacity } = lens.uniforms;
  if (tintColor?.type !== 'color' || tintOpacity?.type !== 'f32') return props;
  const [r, g, b] = resolveColorToSrgb(tintColor.value, context.theme);
  const uniforms = { ...lens.uniforms, tintOpacity: { type: 'f32', value: 0 } as const };
  const clear = { ...material, passes: [{ ...lens, uniforms }, ...others] };
  const tint = { backgroundColor: `rgba(${r}, ${g}, ${b}, ${tintOpacity.value})` };
  return {
    ...props,
    style: { ...props.style, material: clear },
    children: isLiquidGlassAvailable() ? (
      props.children
    ) : (
      <>
        <View style={[StyleSheet.absoluteFill, tint]} />
        {props.children}
      </>
    ),
  };
}

/** React Native as KGX draws on it, with what only an app with native code of its own can add. */
export const MOBILE_HOST: typeof REACT_NATIVE_HOST = {
  ...REACT_NATIVE_HOST,
  renderBox: (props, context) =>
    REACT_NATIVE_HOST.renderBox?.(withTintOnTop(props, context), context),
  renderScrollView: (props, context) =>
    REACT_NATIVE_HOST.renderScrollView?.(withFade(props), context),
  renderProgressiveBlur: (props, context) => <ProgressiveBlur props={props} context={context} />,
};

/** Registers what KGX draws glass, blur and video with. Call it once, before the first screen. */
export function registerGlass(): void {
  registerExpoPorts();
  if (!android || !blurs) return;
  const Page = requireNativeView<NativeBackdropSourceProps>('HausGlass', 'HausSourceView');
  const Sheet = requireNativeView<BackdropProps>('HausGlass', 'HausBackdropView');
  const { edgeWidth, refractionStrength, dispersion, saturation } = DEFAULT_LIQUID_GLASS_SETTINGS;

  function BackdropSource({ style, children }: NativeBackdropSourceProps): ReactNode {
    useLayoutEffect(() => {
      count(1);
      return () => count(-1);
    }, []);
    return (
      <InsidePage value={true}>
        <Page style={style}>{children}</Page>
      </InsidePage>
    );
  }

  function Backdrop({ radius, glass, cornerRadius, style }: NativeBackdropProps): ReactNode {
    if (!glass) return <Sheet sigma={radius} style={style} />;
    return (
      <Sheet
        sigma={Math.min(LENS_BLUR_PX, radius)}
        cornerRadius={cornerRadius}
        bevel={edgeWidth}
        refraction={refractionStrength}
        dispersion={dispersion}
        saturation={saturation}
        style={style}
      />
    );
  }
  registerReactNativePorts({ Backdrop, BackdropSource });
}
