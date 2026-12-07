/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import * as React from 'react';
import type { UiTheme } from '../../ir/node.js';
import type { ChartScene } from '../core/scene.js';
import type { HausChartSpec } from '../core/types.js';
import { paintChartSceneToCanvas, type CanvasElementLike } from './canvas.js';
import { applyEntranceToScene, interpolateChartScenes } from './motion.js';

function scheduleChartFrame(cb: (nowMs: number) => void): () => void {
  const raf = globalThis.requestAnimationFrame;
  const caf = globalThis.cancelAnimationFrame;
  if (typeof raf === 'function') {
    const id = raf(cb);
    return () => {
      if (typeof caf === 'function') caf(id);
    };
  }
  const timer = setTimeout(() => cb(performance.now()), 16);
  return () => clearTimeout(timer);
}

type ActiveAnimState =
  | {
      readonly mode: 'entrance';
      readonly kind: HausChartSpec['kind'];
      readonly startMs: number;
      readonly durationMs: number;
    }
  | {
      readonly mode: 'morph';
      readonly from: ChartScene;
      readonly startMs: number;
      readonly durationMs: number;
    };

/**
 * Drives Retina Canvas2D chart painting with smooth Apple-Way entrance reveals on initial mount,
 * continuous mid-flight retargetable morphing on data/theme/range changes, instant hover scrubbing,
 * and zero idle frames once settled.
 */
export function useAnimatedChartCanvas(params: {
  readonly useCanvas: boolean;
  readonly canvasRef: React.RefObject<CanvasElementLike | null>;
  readonly scene: ChartScene;
  readonly spec: HausChartSpec;
  readonly width: number;
  readonly height: number;
  readonly theme: UiTheme;
  readonly hiddenIds: ReadonlySet<string>;
  readonly dpr: number;
  readonly reducedMotion: boolean;
}): void {
  const { useCanvas, canvasRef, scene, spec, width, height, theme, hiddenIds, dpr, reducedMotion } =
    params;

  const motionEnabled = !reducedMotion && spec.motion?.enabled !== false;
  const entranceEnabled = motionEnabled && spec.motion?.entrance !== false;
  const entranceDurationMs = Math.max(80, spec.motion?.entranceDurationMs ?? 480);
  const updateDurationMs = Math.max(60, spec.motion?.updateDurationMs ?? 320);
  const hoverDurationMs = Math.max(40, spec.motion?.hoverDurationMs ?? 125);

  const displayedSceneRef = React.useRef<ChartScene | null>(null);
  const targetSceneRef = React.useRef(scene);
  targetSceneRef.current = scene;
  const animCancelRef = React.useRef<(() => void) | null>(null);
  const animStateRef = React.useRef<ActiveAnimState | null>(null);
  const prevStructuralRef = React.useRef<{
    readonly kind: HausChartSpec['kind'];
    readonly spec: HausChartSpec;
    readonly width: number;
    readonly height: number;
    readonly theme: UiTheme;
    readonly hiddenIds: ReadonlySet<string>;
  } | null>(null);

  React.useEffect(() => {
    return () => {
      animCancelRef.current?.();
      animCancelRef.current = null;
      animStateRef.current = null;
    };
  }, []);

  React.useLayoutEffect(() => {
    if (!useCanvas) return;
    const node = canvasRef.current;
    if (!node || typeof node.getContext !== 'function') return;

    const paintOptions = {
      dpr,
      fontSans: theme.palette.fontFamilies.sans,
      fontMono: theme.palette.fontFamilies.mono,
    };

    const paintNow = (frameScene: ChartScene) => {
      displayedSceneRef.current = frameScene;
      paintChartSceneToCanvas(node, frameScene, paintOptions);
    };

    const stopAnim = () => {
      animCancelRef.current?.();
      animCancelRef.current = null;
      animStateRef.current = null;
    };

    const startLoop = () => {
      animCancelRef.current?.();
      const tick = (nowMs: number) => {
        const currentNode = canvasRef.current;
        const state = animStateRef.current;
        if (!currentNode || typeof currentNode.getContext !== 'function' || !state) {
          stopAnim();
          return;
        }
        const elapsed = Math.max(0, nowMs - state.startMs);
        const progress = Math.min(1, elapsed / state.durationMs);
        const target = targetSceneRef.current;
        const frameScene =
          progress >= 1
            ? target
            : state.mode === 'entrance'
              ? applyEntranceToScene(target, state.kind, progress)
              : interpolateChartScenes(state.from, target, progress);
        displayedSceneRef.current = frameScene;
        paintChartSceneToCanvas(currentNode, frameScene, paintOptions);
        if (progress < 1) {
          animCancelRef.current = scheduleChartFrame(tick);
        } else {
          animCancelRef.current = null;
          animStateRef.current = null;
        }
      };
      animCancelRef.current = scheduleChartFrame(tick);
    };

    const prev = prevStructuralRef.current;
    const nextStructural = { kind: spec.kind, spec, width, height, theme, hiddenIds };
    prevStructuralRef.current = nextStructural;

    const isHoverOnly =
      prev !== null &&
      prev.kind === nextStructural.kind &&
      prev.spec === nextStructural.spec &&
      prev.width === nextStructural.width &&
      prev.height === nextStructural.height &&
      prev.theme === nextStructural.theme &&
      prev.hiddenIds === nextStructural.hiddenIds;

    if (scene.empty || !motionEnabled) {
      stopAnim();
      paintNow(scene);
      return;
    }

    if (isHoverOnly) {
      const activeState = animStateRef.current;
      // If entrance is still running, let it smoothly land on the updated hovered targetSceneRef.
      if (activeState?.mode === 'entrance') return;
      const fromScene = displayedSceneRef.current;
      if (!fromScene || fromScene.empty) {
        paintNow(scene);
        return;
      }
      // Smooth 120fps retargetable glide for crosshairs, active focus dots, bars, and donut wedges.
      animStateRef.current = {
        mode: 'morph',
        from: fromScene,
        startMs: performance.now(),
        durationMs: hoverDurationMs,
      };
      paintNow(interpolateChartScenes(fromScene, scene, 0.06));
      startLoop();
      return;
    }

    const isMountOrKindSwitch = prev === null || prev.kind !== spec.kind;
    const sizeChanged =
      prev !== null && (Math.abs(prev.width - width) > 2 || Math.abs(prev.height - height) > 2);

    if (isMountOrKindSwitch) {
      stopAnim();
      if (!entranceEnabled) {
        paintNow(scene);
        return;
      }
      animStateRef.current = {
        mode: 'entrance',
        kind: spec.kind,
        startMs: performance.now(),
        durationMs: entranceDurationMs,
      };
      paintNow(applyEntranceToScene(scene, spec.kind, 0.04));
      startLoop();
      return;
    }

    const fromScene = displayedSceneRef.current;
    if (!fromScene || fromScene.empty || sizeChanged) {
      stopAnim();
      paintNow(scene);
      return;
    }

    animStateRef.current = {
      mode: 'morph',
      from: fromScene,
      startMs: performance.now(),
      durationMs: updateDurationMs,
    };
    paintNow(interpolateChartScenes(fromScene, scene, 0.03));
    startLoop();
  }, [
    useCanvas,
    canvasRef,
    scene,
    spec,
    width,
    height,
    hiddenIds,
    dpr,
    motionEnabled,
    entranceEnabled,
    entranceDurationMs,
    updateDurationMs,
    hoverDurationMs,
    theme,
  ]);
}
