/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useEffect, useLayoutEffect, useMemo, useRef, type ComponentProps } from 'react';
import {
  Animated,
  Easing,
  LayoutAnimation,
  Pressable,
  Text,
  TextInput,
  View,
  type GestureResponderEvent,
  type LayoutChangeEvent,
  type ViewStyle,
} from 'react-native';
import { SvgXml } from 'react-native-svg';
import { buildGpuiSvgSource } from '../gpui/vector.js';
import type { UiMotionSpec } from '../ir/motion.js';
import { UiNode, type UiStyleSpec } from '../ir/node.js';
import type { RenderContext } from '../renderers/contract.js';
import type { HostBoxProps, HostMotionLayerHandle, UiContentHost } from '../renderers/host.js';
import type { HostSurfacePointerEvent } from '../renderers/host-media.js';
import { mergeMotionLayerIntoStyle } from '../renderers/motion/imperative.js';
import { ReactNativeRenderer } from '../renderers/react-native.js';
import { assignRef } from '../renderers/scroll-handle.js';
import { NativeCanvas } from './canvas/index.js';

const renderer = new ReactNativeRenderer();
const styleFor = (style: UiStyleSpec | undefined, context: RenderContext): ViewStyle => {
  const base = renderer.render(new UiNode({ kind: 'box', style }), context).style;
  const spec = style?.transform;
  if (!spec) return base;
  const transforms: ViewStyle['transform'] = [
    ...(spec.translateX !== undefined ? [{ translateX: spec.translateX }] : []),
    ...(spec.translateY !== undefined ? [{ translateY: spec.translateY }] : []),
    ...(spec.scale !== undefined ? [{ scale: spec.scale }] : []),
    ...(spec.scaleX !== undefined ? [{ scaleX: spec.scaleX }] : []),
    ...(spec.scaleY !== undefined ? [{ scaleY: spec.scaleY }] : []),
    ...(spec.rotateDeg !== undefined ? [{ rotate: `${spec.rotateDeg}deg` }] : []),
  ];
  return transforms.length > 0 ? { ...base, transform: transforms } : base;
};

function NativePeriodicMotionBox({
  props,
  motion,
  context,
}: {
  readonly props: HostBoxProps;
  readonly motion: UiMotionSpec;
  readonly context: RenderContext;
}) {
  const progress = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    progress.setValue(0);
    const loop = Animated.loop(
      Animated.timing(progress, {
        toValue: 1,
        duration: motion.durationMs,
        easing: Easing.linear,
        useNativeDriver: true,
      }),
    );
    loop.start();
    return () => loop.stop();
  }, [motion.durationMs, progress]);

  const rawOpacity = motion.animate.opacity;
  const frames = Array.isArray(rawOpacity) ? rawOpacity : undefined;
  const times =
    motion.times && frames && motion.times.length === frames.length
      ? [...motion.times]
      : frames
        ? frames.map((_, index) => index / Math.max(1, frames.length - 1))
        : undefined;
  const animatedOpacity =
    frames && times && frames.length >= 2
      ? progress.interpolate({ inputRange: times, outputRange: [...frames] })
      : undefined;

  return (
    <Animated.View
      nativeID={props.id}
      style={[
        styleFor(props.style, context),
        animatedOpacity !== undefined ? { opacity: animatedOpacity } : null,
      ]}
    >
      {props.children}
    </Animated.View>
  );
}

let lastConfiguredTransition = '';

type AnimatedViewStyle = ComponentProps<typeof Animated.View>['style'];

function NativeLayoutBox({
  props,
  context,
  animatedStyle,
}: {
  readonly props: HostBoxProps;
  readonly context: RenderContext;
  readonly animatedStyle?: AnimatedViewStyle;
}) {
  const prevTokenRef = useRef(props.layoutTransition);
  const boundsRef = useRef({ width: 0, height: 0 });
  const capturedRef = useRef(false);
  useLayoutEffect(() => {
    const next = props.layoutTransition;
    if (
      next &&
      prevTokenRef.current !== undefined &&
      prevTokenRef.current !== next &&
      !context.viewport.reducedMotion &&
      lastConfiguredTransition !== next
    ) {
      lastConfiguredTransition = next;
      LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
    }
    prevTokenRef.current = next;
  }, [context.viewport.reducedMotion, props.layoutTransition]);

  const hasSurfacePointer = Boolean(
    props.onPointerDownEvent ||
    props.onPointerMoveEvent ||
    props.onPointerUpEvent ||
    props.onPointerCancel,
  );
  const toSurfaceEvent = (event: GestureResponderEvent): HostSurfacePointerEvent => ({
    pointerId: 1,
    pointerType: 'touch',
    button: 0,
    buttons: 1,
    clientX: event.nativeEvent.locationX,
    clientY: event.nativeEvent.locationY,
    rect: { left: 0, top: 0, width: boundsRef.current.width, height: boundsRef.current.height },
    setPointerCapture: () => {
      capturedRef.current = true;
    },
    hasPointerCapture: () => capturedRef.current,
    releasePointerCapture: () => {
      capturedRef.current = false;
    },
  });

  const baseStyle = styleFor(mergeMotionLayerIntoStyle(props.style, props.motionLayer), context);
  const viewProps = {
    onLayout:
      props.onLayout || hasSurfacePointer
        ? (event: LayoutChangeEvent) => {
            boundsRef.current = {
              width: event.nativeEvent.layout.width,
              height: event.nativeEvent.layout.height,
            };
            props.onLayout?.(event.nativeEvent.layout);
          }
        : undefined,
    nativeID: props.id,
    style: baseStyle,
    accessible: props.ariaLabel ? true : undefined,
    accessibilityLabel: props.ariaLabel,
    ...(hasSurfacePointer
      ? {
          onStartShouldSetResponder: () => true,
          onMoveShouldSetResponder: () => true,
          onResponderTerminationRequest: () => false,
          onResponderGrant: (event: GestureResponderEvent) => {
            capturedRef.current = true;
            props.onPointerDown?.();
            props.onPointerDownEvent?.(toSurfaceEvent(event));
          },
          onResponderMove: (event: GestureResponderEvent) => {
            props.onPointerMoveEvent?.(toSurfaceEvent(event));
          },
          onResponderRelease: (event: GestureResponderEvent) => {
            capturedRef.current = false;
            props.onPointerUpEvent?.(toSurfaceEvent(event));
          },
          onResponderTerminate: () => {
            capturedRef.current = false;
            props.onPointerCancel?.();
          },
        }
      : {}),
    children: props.children,
  };
  if (animatedStyle) {
    return <Animated.View {...viewProps} style={[baseStyle, animatedStyle]} />;
  }
  return props.onPress && !hasSurfacePointer ? (
    <Pressable {...viewProps} onPress={props.onPress} accessibilityRole="button" />
  ) : (
    <View {...viewProps} />
  );
}

function NativeImperativeMotionBox({
  props,
  context,
}: {
  readonly props: HostBoxProps;
  readonly context: RenderContext;
}) {
  const init = props.motionLayer;
  const valsRef = useRef<{
    left: Animated.Value | null;
    top: Animated.Value | null;
    x: Animated.Value;
    y: Animated.Value;
    scale: Animated.Value;
    scaleX: Animated.Value;
    scaleY: Animated.Value;
    opacity: Animated.Value | null;
    width: Animated.Value | null;
    height: Animated.Value | null;
  } | null>(null);
  if (!valsRef.current) {
    valsRef.current = {
      left: init?.left !== undefined ? new Animated.Value(init.left) : null,
      top: init?.top !== undefined ? new Animated.Value(init.top) : null,
      x: new Animated.Value(init?.x ?? 0),
      y: new Animated.Value(init?.y ?? 0),
      scale: new Animated.Value(init?.scale ?? 1),
      scaleX: new Animated.Value(init?.scaleX ?? 1),
      scaleY: new Animated.Value(init?.scaleY ?? 1),
      opacity: init?.opacity !== undefined ? new Animated.Value(init.opacity) : null,
      width: init?.width !== undefined ? new Animated.Value(init.width) : null,
      height: init?.height !== undefined ? new Animated.Value(init.height) : null,
    };
  }
  const vals = valsRef.current;

  const handle = useMemo<HostMotionLayerHandle>(
    () => ({
      set(next) {
        if (next.left !== undefined) vals.left?.setValue(next.left);
        if (next.top !== undefined) vals.top?.setValue(next.top);
        if (next.x !== undefined) vals.x.setValue(next.x);
        if (next.y !== undefined) vals.y.setValue(next.y);
        if (next.scale !== undefined) vals.scale.setValue(next.scale);
        if (next.scaleX !== undefined) vals.scaleX.setValue(next.scaleX);
        if (next.scaleY !== undefined) vals.scaleY.setValue(next.scaleY);
        if (next.opacity !== undefined) vals.opacity?.setValue(next.opacity);
        if (next.width !== undefined) vals.width?.setValue(next.width);
        if (next.height !== undefined) vals.height?.setValue(next.height);
      },
    }),
    [vals],
  );

  useLayoutEffect(() => {
    assignRef(props.motionLayerRef, handle);
    return () => assignRef(props.motionLayerRef, null);
  }, [handle, props.motionLayerRef]);

  const animatedStyle: AnimatedViewStyle = {
    ...(vals.left ? { left: vals.left } : {}),
    ...(vals.top ? { top: vals.top } : {}),
    ...(vals.width ? { width: vals.width } : {}),
    ...(vals.height ? { height: vals.height } : {}),
    ...(vals.opacity ? { opacity: vals.opacity } : {}),
    transform: [
      { translateX: vals.x },
      { translateY: vals.y },
      { scale: vals.scale },
      { scaleX: vals.scaleX },
      { scaleY: vals.scaleY },
    ],
  };

  return (
    <NativeLayoutBox
      props={{ ...props, motionLayer: undefined }}
      context={context}
      animatedStyle={animatedStyle}
    />
  );
}

export const REACT_NATIVE_CONTENT_HOST: UiContentHost = {
  renderGlassRim: () => null,
  renderDivider: ({ id, style }, context) => (
    <View nativeID={id} style={styleFor(style, context)} />
  ),
  renderBox: (boxProps, context) => {
    if (boxProps.motionLayerRef) {
      return <NativeImperativeMotionBox props={boxProps} context={context} />;
    }
    if (
      boxProps.motion &&
      boxProps.motion.repeat === 'Infinity' &&
      !context.viewport.reducedMotion
    ) {
      return (
        <NativePeriodicMotionBox props={boxProps} motion={boxProps.motion} context={context} />
      );
    }
    if (
      boxProps.layoutTransition !== undefined ||
      boxProps.onLayout ||
      boxProps.onPointerDownEvent ||
      boxProps.onPointerMoveEvent ||
      boxProps.onPointerUpEvent ||
      boxProps.onPointerCancel
    ) {
      return <NativeLayoutBox props={boxProps} context={context} />;
    }
    const { children, style, motionLayer, id, ariaLabel, onPress } = boxProps;
    const props = {
      nativeID: id,
      style: styleFor(mergeMotionLayerIntoStyle(style, motionLayer), context),
      accessible: ariaLabel ? true : undefined,
      accessibilityLabel: ariaLabel,
      children,
    };
    return onPress ? (
      <Pressable {...props} onPress={onPress} accessibilityRole="button" />
    ) : (
      <View {...props} />
    );
  },
  renderText: ({ children, style }, context) => (
    <Text style={styleFor(style, context)} numberOfLines={style?.typography?.maxLines}>
      {children}
    </Text>
  ),
  renderHeading: ({ children, style, id }, context) => (
    <Text nativeID={id} accessibilityRole="header" style={styleFor(style, context)}>
      {children}
    </Text>
  ),
  renderTextInput: (
    {
      id,
      value,
      placeholder,
      disabled,
      readOnly,
      maxLength,
      inputType,
      autoFocus,
      ariaLabel,
      style,
      onChange,
      onSubmit,
      onFocus,
      onBlur,
    },
    context,
  ) => (
    <TextInput
      nativeID={id}
      accessibilityLabel={ariaLabel}
      value={value}
      placeholder={placeholder}
      placeholderTextColor={context.theme.mode === 'dark' ? '#7d7d85' : '#8a8a8e'}
      editable={!disabled && !readOnly}
      maxLength={maxLength}
      autoFocus={autoFocus}
      autoCapitalize="none"
      autoCorrect={false}
      secureTextEntry={inputType === 'password'}
      keyboardType={
        inputType === 'url' ? 'url' : inputType === 'email' ? 'email-address' : 'default'
      }
      returnKeyType="go"
      onChangeText={onChange}
      onSubmitEditing={onSubmit}
      onFocus={onFocus}
      onBlur={onBlur}
      style={styleFor(style, context)}
    />
  ),
  renderPressable: (
    { children, style, id, ariaLabel, ariaExpanded, ariaPressed, disabled, onActivate },
    context,
  ) => (
    <Pressable
      nativeID={id}
      accessibilityRole="button"
      accessibilityLabel={ariaLabel}
      accessibilityState={{ disabled, selected: ariaPressed, expanded: ariaExpanded }}
      disabled={disabled}
      onPress={() => onActivate?.({ source: 'touch' })}
      style={styleFor(style, context)}
    >
      {children}
    </Pressable>
  ),
  renderCanvas: (canvasProps, context) => (
    <NativeCanvas props={canvasProps} style={styleFor(canvasProps.style, context)} />
  ),
  renderVector: (vectorProps) => {
    const { rawSvgMarkup, width, height, stroke, ariaHidden, ariaLabel } = vectorProps;
    const xml = rawSvgMarkup ?? buildGpuiSvgSource(vectorProps) ?? null;
    return (
      <SvgXml
        xml={xml}
        width={width}
        height={height}
        color={stroke}
        accessible={!ariaHidden}
        accessibilityLabel={ariaLabel}
        importantForAccessibility={ariaHidden ? 'no-hide-descendants' : 'auto'}
      />
    );
  },
};
