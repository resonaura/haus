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
  type ReactElement,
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
import {
  DEFAULT_LIQUID_GLASS_SETTINGS,
  GradientMaterial,
  normalizeMaterialIR,
  rgba,
  type GradientStop,
} from '@kgx/ir';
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

const Sheet =
  module && blurs && android
    ? requireNativeView<BackdropProps>('HausGlass', 'HausBackdropView')
    : null;

/** Thick glass over all of the view it lies in. */
function Glass({
  radius,
  cornerRadius,
}: {
  readonly radius: number;
  readonly cornerRadius: number;
}): ReactNode {
  const { edgeWidth, refractionStrength, dispersion, saturation } = DEFAULT_LIQUID_GLASS_SETTINGS;
  return (
    Sheet && (
      <Sheet
        sigma={Math.min(LENS_BLUR_PX, radius)}
        cornerRadius={cornerRadius}
        bevel={edgeWidth}
        refraction={refractionStrength}
        dispersion={dispersion}
        saturation={saturation}
        style={StyleSheet.absoluteFill}
      />
    )
  );
}

/** Android blurs a picture of the page, so there has to be one. KGX asks for none inside a page. */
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
  if (!Progressive || (!found && !inside) || context.viewport.reducedTransparency)
    return REACT_NATIVE_HOST.renderProgressiveBlur?.(props, context);
  return REACT_NATIVE_HOST.renderBox(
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
function glassOf(props: HostBoxProps, context: RenderContext) {
  const material = normalizeMaterialIR(props.style?.material);
  const [lens, ...others] = material?.kind === 'shader' ? material.passes : [];
  if (Platform.isTV || context.viewport.reducedTransparency || !lens) return null;
  if (material?.kind !== 'shader' || !material.backdrop?.blurRadius) return null;
  const { tintColor, tintOpacity } = lens.uniforms;
  if (tintColor?.type !== 'color' || tintOpacity?.type !== 'f32') return null;
  const [r, g, b] = resolveColorToSrgb(tintColor.value, context.theme);
  const uniforms = { ...lens.uniforms, tintOpacity: { type: 'f32', value: 0 } as const };
  return {
    clear: { ...material, passes: [{ ...lens, uniforms }, ...others] },
    radius: material.backdrop.blurRadius,
    tint: `rgba(${r}, ${g}, ${b}, ${tintOpacity.value})`,
  };
}

/**
 * iOS takes a clear colour for a black one, and halfway to a light colour there is a grey band. So
 * a clear stop has the colours beside it. KGX does this itself after 0.1.0-alpha.4.
 */
function evenOut(props: HostBoxProps, { theme }: RenderContext): HostBoxProps {
  const ir = normalizeMaterialIR(props.style?.material);
  if (android || ir?.kind !== 'gradient') return props;
  const alpha = ({ color }: GradientStop) => resolveColorToSrgb(color, theme)[3];
  if (ir.stops.every((stop) => alpha(stop) > 0)) return props;
  const stops = ir.stops.flatMap((stop, index) => {
    if (alpha(stop) > 0) return [stop];
    return [ir.stops[index - 1], ir.stops[index + 1]].flatMap((beside) => {
      if (!beside) return [];
      const [r, g, b] = resolveColorToSrgb(beside.color, theme);
      return [{ offset: stop.offset, color: rgba(r, g, b, 0) }];
    });
  });
  const material = new GradientMaterial(stops, ir.angleDeg, ir.gradientType, ir.blur, ir.radial);
  return { ...props, style: { ...props.style, material } };
}

/** A box calls this while it renders. It adds no component of its own, as an app has many boxes. */
function renderBox(props: HostBoxProps, context: RenderContext): ReactElement {
  const glass = glassOf(props, context);
  if (!glass) return REACT_NATIVE_HOST.renderBox(evenOut(props, context), context);
  const inside = use(InsidePage);
  const { corners, ...style } = props.style ?? {};
  // KGX makes glass in a page solid on Android. Here it can show what the page has below it.
  const own = inside && Sheet;
  return REACT_NATIVE_HOST.renderBox(
    {
      ...props,
      style: { ...style, corners, material: own ? undefined : glass.clear },
      children: isLiquidGlassAvailable() ? (
        props.children
      ) : (
        <>
          {own && <Glass radius={glass.radius} cornerRadius={corners?.topLeft ?? 0} />}
          <View style={[StyleSheet.absoluteFill, { backgroundColor: glass.tint }]} />
          {props.children}
        </>
      ),
    },
    context,
  );
}

/** React Native as KGX draws on it, with what only an app with native code of its own can add. */
export const MOBILE_HOST: typeof REACT_NATIVE_HOST = {
  ...REACT_NATIVE_HOST,
  renderBox,
  renderScrollView: (props, context) =>
    REACT_NATIVE_HOST.renderScrollView?.(withFade(props), context),
  renderProgressiveBlur: (props, context) => <ProgressiveBlur props={props} context={context} />,
};

/** Registers what KGX draws glass, blur and video with. Call it once, before the first screen. */
export function registerGlass(): void {
  registerExpoPorts();
  if (!android || !blurs) return;
  const Page = requireNativeView<NativeBackdropSourceProps>('HausGlass', 'HausSourceView');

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
    if (glass) return <Glass radius={radius} cornerRadius={cornerRadius} />;
    return Sheet && <Sheet sigma={radius} style={style} />;
  }
  registerReactNativePorts({ Backdrop, BackdropSource });
}
