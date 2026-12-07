/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import type * as React from 'react';
import type { ViewProps } from 'react-native';

/** Structural subset of `expo-gl`'s `ExpoWebGLRenderingContext` used by Three.js and raw WebGL. */
export interface ExpoGlContextLike extends Record<string, unknown> {
  readonly drawingBufferWidth: number;
  readonly drawingBufferHeight: number;
  flush?: () => void;
  endFrameEXP: () => void;
  pixelStorei?: (pname: number, param: number | boolean) => void;
  getShaderPrecisionFormat?: (
    shaderType: number,
    precisionType: number,
  ) => { rangeMin: number; rangeMax: number; precision: number } | null;
}

export interface ExpoGlViewProps extends ViewProps {
  readonly msaaSamples?: number;
  readonly onContextCreate: (gl: ExpoGlContextLike) => void;
}

export type ExpoGlViewComponent = React.ComponentType<ExpoGlViewProps>;

let registeredGlView: ExpoGlViewComponent | null | undefined;
let loadPromise: Promise<ExpoGlViewComponent | null> | null = null;

/** Allows apps or tests to explicitly register a `GLView` implementation (e.g. `expo-gl`). */
export function registerReactNativeGlView(component: ExpoGlViewComponent | null): void {
  registeredGlView = component;
}

/** Lazily loads `GLView` from `expo-gl` without hard-crashing non-Expo test runtimes. */
export async function resolveReactNativeGlView(): Promise<ExpoGlViewComponent | null> {
  if (registeredGlView !== undefined) return registeredGlView;
  if (!loadPromise) {
    loadPromise = import('expo-gl')
      .then((mod) => {
        const candidate = (mod as { readonly GLView?: unknown }).GLView;
        registeredGlView =
          typeof candidate === 'function' || (typeof candidate === 'object' && candidate !== null)
            ? (candidate as ExpoGlViewComponent)
            : null;
        return registeredGlView;
      })
      .catch(() => {
        registeredGlView = null;
        return null;
      });
  }
  return loadPromise;
}
