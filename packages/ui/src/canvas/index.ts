/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

export { Canvas, computeCanvasSize, presentCanvas, resolveCanvasDpr } from './canvas.js';
export {
  OrbitRig,
  type OrbitPointerReleaseResult,
  type OrbitPreset,
  type OrbitRigOptions,
} from './orbit.js';
export { disposeThreeObject, ThreeCanvas } from './three.js';
export type {
  CanvasContextAttributes,
  CanvasContextKind,
  CanvasFrameloop,
  CanvasFrameState,
  CanvasHandle,
  CanvasPointerInfo,
  CanvasProps,
  CanvasReadyEvent,
  CanvasRectLike,
  CanvasSize,
  ThreeCanvasProps,
  ThreeFrameContext,
  ThreeSceneContext,
  ThreeTapEvent,
  UniversalCanvasElement,
} from './types.js';
