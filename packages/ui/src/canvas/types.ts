/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import type * as React from 'react';
import type * as THREE from 'three';
import type { UiStyleSpec } from '../ir/node.js';
import type {
  HostMediaDataAttrs,
  HostMediaKeyEvent,
  HostMediaSurfaceTokens,
  HostSurfacePointerEvent,
  HostSurfaceWheelEvent,
} from '../renderers/host-media.js';
import type { OrbitRig, OrbitRigOptions } from './orbit.js';

export type CanvasContextKind = '2d' | 'webgl' | 'webgl2';
export type CanvasFrameloop = 'always' | 'demand' | 'never';

export interface CanvasContextAttributes {
  readonly alpha?: boolean;
  readonly antialias?: boolean;
  readonly depth?: boolean;
  readonly stencil?: boolean;
  readonly premultipliedAlpha?: boolean;
  readonly preserveDrawingBuffer?: boolean;
  readonly powerPreference?: 'default' | 'high-performance' | 'low-power';
}

export interface CanvasSize {
  readonly width: number;
  readonly height: number;
  readonly pixelWidth: number;
  readonly pixelHeight: number;
  readonly dpr: number;
}

export interface CanvasRectLike {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

/**
 * Platform-neutral canvas element contract satisfied by:
 * - Browser / Electron `HTMLCanvasElement`
 * - GPUI + GPUIX `GpuiCanvasElement` (Skia 2D + OpenGL Core WebGL2)
 * - React Native `ReactNativeWebGLCanvas` (`expo-gl`) and `ReactNativeCanvas2dElement` (`SvgXml`)
 */
export interface UniversalCanvasElement {
  width: number;
  height: number;
  readonly clientWidth?: number;
  readonly clientHeight?: number;
  readonly style?: Record<string, string>;
  getContext(contextId: string, options?: Record<string, unknown>): unknown;
  getBoundingClientRect?(): CanvasRectLike;
  addEventListener?(type: string, listener: (event: Record<string, unknown>) => void): void;
  removeEventListener?(type: string, listener: (event: Record<string, unknown>) => void): void;
  present?(): void;
  flush?(): void;
  dispose?(): void;
}

export interface CanvasPointerInfo {
  readonly x: number;
  readonly y: number;
  /** Normalized horizontal coordinate in `[0, 1]` (left -> right). */
  readonly u: number;
  /** Normalized vertical coordinate in `[0, 1]` (top -> bottom). */
  readonly v: number;
  /** WebGL Normalized Device Coordinate X in `[-1, 1]` (left -> right). */
  readonly ndcX: number;
  /** WebGL Normalized Device Coordinate Y in `[-1, 1]` (bottom -> top). */
  readonly ndcY: number;
  readonly pointerId: number;
  readonly pointerType: string;
  readonly button: number;
  readonly buttons: number;
  readonly rect: CanvasRectLike;
  readonly raw: HostSurfacePointerEvent;
  preventDefault(): void;
  stopPropagation(): void;
}

export interface CanvasHandle {
  readonly canvas: UniversalCanvasElement | null;
  readonly context: unknown;
  readonly size: CanvasSize;
  /** Flushes/presents the current framebuffer (`gl.endFrameEXP` on RN, GPU upload on GPUI). */
  present(): void;
  /** Schedules a render tick when `frameloop="demand"`. */
  invalidate(): void;
}

export interface CanvasReadyEvent {
  readonly canvas: UniversalCanvasElement;
  readonly context: unknown;
  readonly size: CanvasSize;
  present(): void;
  invalidate(): void;
}

export interface CanvasFrameState {
  readonly canvas: UniversalCanvasElement;
  readonly context: unknown;
  readonly size: CanvasSize;
  readonly timeSec: number;
  readonly deltaSec: number;
  readonly frameIndex: number;
  present(): void;
  invalidate(): void;
}

export interface CanvasProps {
  readonly id?: string;
  readonly className?: string;
  readonly style?: UiStyleSpec;
  readonly surfaceTokens?: HostMediaSurfaceTokens;
  readonly dataAttrs?: HostMediaDataAttrs;
  readonly role?: string;
  readonly tabIndex?: number;
  readonly ariaHidden?: boolean;
  readonly ariaLabel?: string;
  readonly ariaValueText?: string;
  readonly context?: CanvasContextKind;
  readonly contextAttributes?: CanvasContextAttributes;
  /** Optional explicit logical/backing width; defaults to measured container layout. */
  readonly width?: number;
  /** Optional explicit logical/backing height; defaults to measured container layout. */
  readonly height?: number;
  /** Device pixel ratio scalar or `[min, max]` clamp (default `[1, 2]`). */
  readonly dpr?: number | readonly [number, number];
  /** Caps total backing pixel count (width * height) to protect GPU fillrate on HiDPI screens. */
  readonly maxBackingPixels?: number;
  readonly frameloop?: CanvasFrameloop;
  /** Optional FPS ceiling for continuous loops (e.g. `60` or `45`) to save power. */
  readonly maxFps?: number;
  readonly paused?: boolean;
  readonly canvasRef?: React.Ref<UniversalCanvasElement | null>;
  readonly handleRef?: React.Ref<CanvasHandle | null>;
  readonly onReady?: (event: CanvasReadyEvent) => void | (() => void);
  readonly onResize?: (size: CanvasSize) => void;
  readonly onFrame?: (frame: CanvasFrameState) => void;
  readonly onContextError?: (error: Error) => void;
  readonly onPointerEnter?: () => void;
  readonly onPointerLeave?: () => void;
  readonly onPointerDown?: (event: CanvasPointerInfo) => void;
  readonly onPointerMove?: (event: CanvasPointerInfo) => void;
  readonly onPointerUp?: (event: CanvasPointerInfo) => void;
  readonly onPointerCancel?: () => void;
  readonly onWheel?: (event: HostSurfaceWheelEvent) => void;
  /** Prevent wheel/trackpad gestures inside this canvas from scrolling enclosing pages. */
  readonly preventWheelScroll?: boolean;
  readonly onClickRatio?: (ratioX: number, ratioY: number) => void;
  readonly onKeyDown?: (event: HostMediaKeyEvent) => void;
  readonly fallback?: React.ReactNode;
}

export interface ThreeSceneContext {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;
  readonly canvas: UniversalCanvasElement;
  readonly size: CanvasSize;
  readonly orbit: OrbitRig | null;
  present(): void;
  invalidate(): void;
}

export interface ThreeFrameContext extends ThreeSceneContext {
  readonly timeSec: number;
  readonly deltaSec: number;
  readonly frameIndex: number;
}

export interface ThreeTapEvent {
  readonly ndcX: number;
  readonly ndcY: number;
  readonly u: number;
  readonly v: number;
  readonly raycaster: THREE.Raycaster;
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;
}

export interface ThreeCanvasProps extends Omit<
  CanvasProps,
  'context' | 'onReady' | 'onFrame' | 'onResize'
> {
  readonly fov?: number;
  readonly near?: number;
  readonly far?: number;
  readonly shadows?: boolean;
  readonly exposure?: number;
  readonly clearColor?: number | string;
  readonly clearAlpha?: number;
  /** Built-in cross-platform drag-orbit + wheel/pinch zoom + tap controller. */
  readonly orbit?: OrbitRigOptions | false;
  /** When true, skips the automatic `renderer.render(scene, camera)` call after `onFrame`. */
  readonly manualRender?: boolean;
  readonly onSceneReady?: (ctx: ThreeSceneContext) => void | (() => void);
  readonly onResize?: (ctx: ThreeSceneContext) => void;
  readonly onFrame?: (ctx: ThreeFrameContext) => void;
  readonly onTap?: (event: ThreeTapEvent) => void;
}
