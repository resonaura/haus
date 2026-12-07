/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import type { ExpoGlContextLike } from './expo-gl.js';

export interface ReactNativeCanvasRect {
  readonly x: number;
  readonly y: number;
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly width: number;
  readonly height: number;
}

type Listener = (event: Record<string, unknown>) => void;

const UNPACK_FLIP_Y_WEBGL = 0x9240;
const UNPACK_PREMULTIPLY_ALPHA_WEBGL = 0x9241;
const UNPACK_COLORSPACE_CONVERSION_WEBGL = 0x9243;

function createThreeCompatibleExpoGl(
  rawGl: ExpoGlContextLike,
  canvas: ReactNativeWebGLCanvas,
): ExpoGlContextLike {
  return new Proxy(rawGl, {
    get(target, prop, receiver) {
      if (prop === 'canvas') return canvas;
      if (prop === 'pixelStorei') {
        return (pname: number, param: number | boolean) => {
          if (
            pname === UNPACK_FLIP_Y_WEBGL ||
            pname === UNPACK_PREMULTIPLY_ALPHA_WEBGL ||
            pname === UNPACK_COLORSPACE_CONVERSION_WEBGL
          ) {
            return;
          }
          try {
            target.pixelStorei?.(pname, param);
          } catch {
            // expo-gl ignores certain desktop-only pixel store hints.
          }
        };
      }
      if (prop === 'getShaderPrecisionFormat') {
        return (shaderType: number, precisionType: number) => {
          const result = target.getShaderPrecisionFormat?.(shaderType, precisionType);
          return result ?? { rangeMin: 127, rangeMax: 127, precision: 23 };
        };
      }
      const value = Reflect.get(target, prop, receiver) as unknown;
      if (typeof value === 'function') {
        return (...args: unknown[]) =>
          (value as (...params: unknown[]) => unknown).apply(target, args);
      }
      return value;
    },
  });
}

function createMiniOwnerDocument(canvas: ReactNativeWebGLCanvas) {
  return {
    createElement: (tag: string) =>
      tag.toLowerCase() === 'canvas' ? canvas : { tagName: tag.toUpperCase(), style: {} },
    createElementNS: (_ns: string, tag: string) =>
      tag.toLowerCase() === 'canvas' ? canvas : { tagName: tag.toUpperCase(), style: {} },
  };
}

/**
 * HTML5 `<canvas>`-compatible wrapper around an `expo-gl` `ExpoWebGLRenderingContext`
 * so `THREE.WebGLRenderer` and raw WebGL1/2 shaders run identically on iOS and Android.
 */
export class ReactNativeWebGLCanvas {
  readonly tagName = 'CANVAS';
  readonly nodeName = 'CANVAS';
  readonly style: Record<string, string> = { width: '', height: '', display: 'block' };
  readonly ownerDocument: ReturnType<typeof createMiniOwnerDocument>;

  private readonly rawGl: ExpoGlContextLike;
  private readonly glProxy: ExpoGlContextLike;
  private _width: number;
  private _height: number;
  private layoutRect: ReactNativeCanvasRect;
  private readonly listeners = new Map<string, Set<Listener>>();
  private disposed = false;

  constructor(gl: ExpoGlContextLike, logicalWidth: number, logicalHeight: number) {
    this.rawGl = gl;
    this._width = Math.max(1, Math.round(gl.drawingBufferWidth || logicalWidth || 300));
    this._height = Math.max(1, Math.round(gl.drawingBufferHeight || logicalHeight || 150));
    const lw = Math.max(1, logicalWidth || this._width);
    const lh = Math.max(1, logicalHeight || this._height);
    this.layoutRect = { x: 0, y: 0, left: 0, top: 0, right: lw, bottom: lh, width: lw, height: lh };
    this.ownerDocument = createMiniOwnerDocument(this);
    this.glProxy = createThreeCompatibleExpoGl(gl, this);
  }

  get width(): number {
    return this.rawGl.drawingBufferWidth > 0 ? this.rawGl.drawingBufferWidth : this._width;
  }

  set width(value: number) {
    this._width = Math.max(1, Math.round(Number(value) || 1));
  }

  get height(): number {
    return this.rawGl.drawingBufferHeight > 0 ? this.rawGl.drawingBufferHeight : this._height;
  }

  set height(value: number) {
    this._height = Math.max(1, Math.round(Number(value) || 1));
  }

  get clientWidth(): number {
    return this.layoutRect.width || this.width;
  }

  get clientHeight(): number {
    return this.layoutRect.height || this.height;
  }

  get offsetWidth(): number {
    return this.clientWidth;
  }

  get offsetHeight(): number {
    return this.clientHeight;
  }

  getContext(contextId: string): ExpoGlContextLike | null {
    if (this.disposed) return null;
    if (contextId === 'webgl2' || contextId === 'webgl' || contextId === 'experimental-webgl') {
      return this.glProxy;
    }
    return null;
  }

  getBoundingClientRect(): ReactNativeCanvasRect {
    return this.layoutRect;
  }

  setLayoutBounds(x: number, y: number, width: number, height: number): void {
    const w = Math.max(1, width);
    const h = Math.max(1, height);
    this.layoutRect = { x, y, left: x, top: y, right: x + w, bottom: y + h, width: w, height: h };
  }

  addEventListener(type: string, listener: Listener): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(type: string, listener: Listener): void {
    this.listeners.get(type)?.delete(listener);
  }

  dispatchEvent(event: Record<string, unknown> & { readonly type: string }): boolean {
    const set = this.listeners.get(event.type);
    if (!set) return true;
    for (const fn of set) fn(event);
    return true;
  }

  setPointerCapture(_pointerId: number): void {
    // React Native responder handles pointer capture natively.
  }

  releasePointerCapture(_pointerId: number): void {
    // React Native responder handles pointer capture natively.
  }

  /** Presents the rendered OpenGL ES framebuffer to Expo's native `GLView`. */
  present(): void {
    if (this.disposed) return;
    this.rawGl.flush?.();
    this.rawGl.endFrameEXP();
  }

  flush(): void {
    this.present();
  }

  dispose(): void {
    this.disposed = true;
    this.listeners.clear();
  }
}

let rnGlobalsInstalled = false;

/** Installs lightweight non-DOM guards so Three.js runs cleanly inside Hermes/React Native. */
export function installReactNativeCanvasGlobals(): void {
  if (rnGlobalsInstalled) return;
  rnGlobalsInstalled = true;
  const g = globalThis as Record<string, unknown>;
  if (g.self === undefined) g.self = globalThis;
}
