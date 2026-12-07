/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  View,
  type GestureResponderEvent,
  type LayoutChangeEvent,
  type ViewStyle,
} from 'react-native';
import { SvgXml } from 'react-native-svg';
import type { HostCanvasProps, HostSurfacePointerEvent } from '../../renderers/host-media.js';
import { assignRef } from '../../renderers/scroll-handle.js';
import { ReactNativeCanvas2dElement } from './canvas-2d.js';
import {
  resolveReactNativeGlView,
  type ExpoGlContextLike,
  type ExpoGlViewComponent,
} from './expo-gl.js';
import { installReactNativeCanvasGlobals, ReactNativeWebGLCanvas } from './webgl-canvas.js';

type ActiveRnCanvas = ReactNativeWebGLCanvas | ReactNativeCanvas2dElement;

function touchDistance(event: GestureResponderEvent): number | null {
  const touches = event.nativeEvent.touches;
  if (!touches || touches.length < 2) return null;
  const a = touches[0];
  const b = touches[1];
  if (!a || !b) return null;
  return Math.hypot(b.pageX - a.pageX, b.pageY - a.pageY);
}

/**
 * Native React Native `<CanvasSurface />` implementation:
 * - `'webgl'` / `'webgl2'`: hardware OpenGL ES 3.0 via `expo-gl`'s `<GLView>` (compatible with Three.js)
 * - `'2d'`: crisp vector-backed HTML5 Canvas 2D rendered via `react-native-svg` `<SvgXml>`
 * - Unified single-finger drag + tap + two-finger pinch-to-zoom responder handling
 */
export function NativeCanvas({
  props,
  style,
}: {
  readonly props: HostCanvasProps;
  readonly style: ViewStyle;
}) {
  installReactNativeCanvasGlobals();
  const wantsWebGl = props.contextKind === 'webgl' || props.contextKind === 'webgl2';
  const [GlView, setGlView] = useState<ExpoGlViewComponent | null>(null);
  const [svgXml, setSvgXml] = useState<string | null>(null);

  const boundsRef = useRef({
    width: props.width ?? 300,
    height: props.height ?? 150,
  });
  const canvasObjRef = useRef<ActiveRnCanvas | null>(null);
  const capturedRef = useRef(false);
  const pinchDistRef = useRef<number | null>(null);
  const downPointRef = useRef<{ x: number; y: number } | null>(null);
  const propsRef = useRef(props);
  propsRef.current = props;

  useEffect(() => {
    if (!wantsWebGl) return;
    let active = true;
    void resolveReactNativeGlView().then((comp) => {
      if (active) setGlView(() => comp);
    });
    return () => {
      active = false;
    };
  }, [wantsWebGl]);

  // Mount Canvas 2D surface immediately when `contextKind` is `'2d'` or unspecified.
  useEffect(() => {
    if (wantsWebGl) return;
    const el = new ReactNativeCanvas2dElement(
      propsRef.current.width ?? boundsRef.current.width,
      propsRef.current.height ?? boundsRef.current.height,
      (xml) => setSvgXml(xml),
    );
    el.setLayoutBounds(0, 0, boundsRef.current.width, boundsRef.current.height);
    canvasObjRef.current = el;
    assignRef(propsRef.current.canvasRef, el);
    propsRef.current.onCanvasReady?.(el);
    return () => {
      propsRef.current.onCanvasReady?.(null);
      assignRef(propsRef.current.canvasRef, null);
      el.dispose();
      if (canvasObjRef.current === el) canvasObjRef.current = null;
    };
  }, [wantsWebGl]);

  // Sync explicit width/height updates on the active canvas object.
  useEffect(() => {
    const el = canvasObjRef.current;
    if (!el) return;
    if (props.width !== undefined) el.width = props.width;
    if (props.height !== undefined) el.height = props.height;
  }, [props.width, props.height]);

  useEffect(() => {
    return () => {
      const current = canvasObjRef.current;
      if (!current) return;
      propsRef.current.onCanvasReady?.(null);
      assignRef(propsRef.current.canvasRef, null);
      current.dispose();
      canvasObjRef.current = null;
    };
  }, []);

  const handleContextCreate = useCallback((gl: ExpoGlContextLike) => {
    canvasObjRef.current?.dispose();
    const rnCanvas = new ReactNativeWebGLCanvas(
      gl,
      boundsRef.current.width,
      boundsRef.current.height,
    );
    rnCanvas.setLayoutBounds(0, 0, boundsRef.current.width, boundsRef.current.height);
    canvasObjRef.current = rnCanvas;
    assignRef(propsRef.current.canvasRef, rnCanvas);
    propsRef.current.onCanvasReady?.(rnCanvas);
  }, []);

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

  const hasInteraction = Boolean(
    props.onPointerDownEvent ||
    props.onPointerMoveEvent ||
    props.onPointerUpEvent ||
    props.onPointerCancel ||
    props.onWheelEvent ||
    props.onClickRatio,
  );

  const handleLayout = (event: LayoutChangeEvent) => {
    const { width, height } = event.nativeEvent.layout;
    if (width <= 0 || height <= 0) return;
    boundsRef.current = { width, height };
    canvasObjRef.current?.setLayoutBounds(0, 0, width, height);
    propsRef.current.onLayout?.({ width, height });
  };

  return (
    <View
      nativeID={props.id}
      accessible={props.ariaHidden ? false : Boolean(props.ariaLabel)}
      accessibilityLabel={props.ariaHidden ? undefined : props.ariaLabel}
      importantForAccessibility={props.ariaHidden ? 'no-hide-descendants' : 'auto'}
      onLayout={handleLayout}
      style={[{ overflow: 'hidden', position: 'relative' }, style]}
      {...(hasInteraction
        ? {
            onStartShouldSetResponder: () => true,
            onMoveShouldSetResponder: () => true,
            onResponderTerminationRequest: () => false,
            onResponderGrant: (event: GestureResponderEvent) => {
              capturedRef.current = true;
              pinchDistRef.current = touchDistance(event);
              downPointRef.current = {
                x: event.nativeEvent.locationX,
                y: event.nativeEvent.locationY,
              };
              const surfaceEv = toSurfaceEvent(event);
              canvasObjRef.current?.dispatchEvent({
                type: 'pointerdown',
                clientX: surfaceEv.clientX,
                clientY: surfaceEv.clientY,
                pointerId: 1,
                pointerType: 'touch',
                button: 0,
                buttons: 1,
              });
              propsRef.current.onPointerDownEvent?.(surfaceEv);
            },
            onResponderMove: (event: GestureResponderEvent) => {
              const dist = touchDistance(event);
              if (dist !== null) {
                if (pinchDistRef.current !== null && propsRef.current.onWheelEvent) {
                  const delta = (pinchDistRef.current - dist) * 2.2;
                  if (Math.abs(delta) > 0.5) {
                    propsRef.current.onWheelEvent({
                      deltaX: 0,
                      deltaY: delta,
                      deltaMode: 0,
                      clientX: event.nativeEvent.locationX,
                      clientY: event.nativeEvent.locationY,
                      preventDefault: () => undefined,
                    });
                  }
                }
                pinchDistRef.current = dist;
                return;
              }
              pinchDistRef.current = null;
              const surfaceEv = toSurfaceEvent(event);
              canvasObjRef.current?.dispatchEvent({
                type: 'pointermove',
                clientX: surfaceEv.clientX,
                clientY: surfaceEv.clientY,
                pointerId: 1,
                pointerType: 'touch',
                button: 0,
                buttons: 1,
              });
              propsRef.current.onPointerMoveEvent?.(surfaceEv);
            },
            onResponderRelease: (event: GestureResponderEvent) => {
              capturedRef.current = false;
              pinchDistRef.current = null;
              const surfaceEv = toSurfaceEvent(event);
              canvasObjRef.current?.dispatchEvent({
                type: 'pointerup',
                clientX: surfaceEv.clientX,
                clientY: surfaceEv.clientY,
                pointerId: 1,
                pointerType: 'touch',
                button: 0,
                buttons: 0,
              });
              propsRef.current.onPointerUpEvent?.(surfaceEv);
              const start = downPointRef.current;
              downPointRef.current = null;
              if (start && propsRef.current.onClickRatio) {
                const moved = Math.hypot(
                  event.nativeEvent.locationX - start.x,
                  event.nativeEvent.locationY - start.y,
                );
                if (moved < 10 && boundsRef.current.width > 0 && boundsRef.current.height > 0) {
                  const rx = Math.max(
                    0,
                    Math.min(1, event.nativeEvent.locationX / boundsRef.current.width),
                  );
                  const ry = Math.max(
                    0,
                    Math.min(1, event.nativeEvent.locationY / boundsRef.current.height),
                  );
                  propsRef.current.onClickRatio(rx, ry);
                }
              }
            },
            onResponderTerminate: () => {
              capturedRef.current = false;
              pinchDistRef.current = null;
              downPointRef.current = null;
              propsRef.current.onPointerCancel?.();
            },
          }
        : {})}
    >
      {wantsWebGl && GlView ? (
        <GlView
          style={{ width: '100%', height: '100%' }}
          msaaSamples={4}
          onContextCreate={handleContextCreate}
        />
      ) : !wantsWebGl && svgXml ? (
        <SvgXml xml={svgXml} width="100%" height="100%" />
      ) : null}
    </View>
  );
}
