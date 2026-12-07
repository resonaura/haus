/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import * as React from 'react';
import * as THREE from 'three';
import type { HostSurfaceWheelEvent } from '../renderers/host-media.js';
import { Canvas } from './canvas.js';
import { OrbitRig } from './orbit.js';
import type {
  CanvasContextAttributes,
  CanvasFrameState,
  CanvasPointerInfo,
  CanvasReadyEvent,
  CanvasSize,
  ThreeCanvasProps,
  ThreeSceneContext,
  UniversalCanvasElement,
} from './types.js';

function disposeMaterial(mat: THREE.Material): void {
  for (const val of Object.values(mat)) {
    if (val && typeof val === 'object' && 'isTexture' in val && val.isTexture) {
      (val as THREE.Texture).dispose();
    }
  }
  mat.dispose();
}

/** Recursively disposes all Three.js geometries, materials, and textures under `root`. */
export function disposeThreeObject(root: THREE.Object3D): void {
  root.traverse((obj) => {
    const candidate = obj as {
      readonly geometry?: THREE.BufferGeometry;
      readonly material?: THREE.Material | THREE.Material[];
    };
    candidate.geometry?.dispose();
    if (Array.isArray(candidate.material)) {
      for (const m of candidate.material) disposeMaterial(m);
    } else if (candidate.material) {
      disposeMaterial(candidate.material);
    }
  });
}

interface InternalThreeState {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;
  readonly canvas: UniversalCanvasElement;
  readonly orbit: OrbitRig | null;
  readonly raycaster: THREE.Raycaster;
  readonly pointerVec: THREE.Vector2;
  size: CanvasSize;
  present: () => void;
  invalidate: () => void;
}

/**
 * High-level Three.js canvas component built on `@haus/ui`'s universal `<Canvas>`.
 * Runs hardware-accelerated WebGL2 Three.js scenes identically across Web/Electron DOM,
 * Haus's GPUI + GPUIX fork, and React Native (`expo-gl`), with built-in spherical orbit/zoom,
 * raycast tap support, demand/always render scheduling, and automatic GPU resource cleanup.
 */
export function ThreeCanvas({
  fov = 40,
  near = 0.1,
  far = 100,
  shadows = false,
  exposure = 1.08,
  clearColor,
  clearAlpha = 0,
  orbit = {},
  manualRender = false,
  contextAttributes,
  onSceneReady,
  onResize,
  onFrame,
  onTap,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onPointerCancel,
  onWheel,
  ...canvasProps
}: ThreeCanvasProps): React.ReactElement {
  const threeRef = React.useRef<InternalThreeState | null>(null);
  const sceneCleanupRef = React.useRef<(() => void) | null>(null);
  const orbitKey = orbit === false ? 'none' : 'enabled';

  const propsRef = React.useRef({
    fov,
    near,
    far,
    shadows,
    exposure,
    clearColor,
    clearAlpha,
    orbit,
    manualRender,
    onSceneReady,
    onResize,
    onFrame,
    onTap,
    onPointerDown,
    onPointerMove,
    onPointerUp,
    onPointerCancel,
    onWheel,
  });
  propsRef.current = {
    fov,
    near,
    far,
    shadows,
    exposure,
    clearColor,
    clearAlpha,
    orbit,
    manualRender,
    onSceneReady,
    onResize,
    onFrame,
    onTap,
    onPointerDown,
    onPointerMove,
    onPointerUp,
    onPointerCancel,
    onWheel,
  };

  const mergedContextAttrs = React.useMemo<CanvasContextAttributes>(
    () => ({
      alpha: true,
      antialias: true,
      depth: true,
      stencil: false,
      powerPreference: 'high-performance',
      ...contextAttributes,
    }),
    [contextAttributes],
  );

  // Keep clearColor / clearAlpha / exposure reactive to live theme changes without recreating WebGL.
  React.useEffect(() => {
    const st = threeRef.current;
    if (!st) return;
    st.renderer.toneMappingExposure = exposure;
    st.renderer.setClearColor(clearColor ?? 0x000000, clearAlpha);
    st.invalidate();
  }, [clearAlpha, clearColor, exposure]);

  const buildSceneContext = React.useCallback((st: InternalThreeState): ThreeSceneContext => {
    return {
      renderer: st.renderer,
      scene: st.scene,
      camera: st.camera,
      canvas: st.canvas,
      size: st.size,
      orbit: st.orbit,
      present: st.present,
      invalidate: st.invalidate,
    };
  }, []);

  const handleReady = React.useCallback(
    (ready: CanvasReadyEvent) => {
      const cfg = propsRef.current;
      const params: Record<string, unknown> = {
        canvas: ready.canvas,
        context: ready.context,
        alpha: mergedContextAttrs.alpha ?? true,
        antialias: mergedContextAttrs.antialias ?? true,
        depth: mergedContextAttrs.depth ?? true,
        stencil: mergedContextAttrs.stencil ?? false,
        powerPreference: mergedContextAttrs.powerPreference ?? 'high-performance',
        preserveDrawingBuffer: mergedContextAttrs.preserveDrawingBuffer ?? false,
      };
      const renderer = new THREE.WebGLRenderer(params as THREE.WebGLRendererParameters);
      renderer.setPixelRatio(1);
      renderer.setSize(ready.size.pixelWidth, ready.size.pixelHeight, false);
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = cfg.exposure;
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      renderer.shadowMap.enabled = cfg.shadows;
      if (cfg.shadows) {
        renderer.shadowMap.type = THREE.PCFSoftShadowMap;
      }
      if (cfg.clearColor !== undefined) {
        renderer.setClearColor(cfg.clearColor, cfg.clearAlpha);
      } else {
        renderer.setClearColor(0x000000, cfg.clearAlpha);
      }

      const scene = new THREE.Scene();
      const aspect = Math.max(0.1, ready.size.width / Math.max(1, ready.size.height));
      const camera = new THREE.PerspectiveCamera(cfg.fov, aspect, cfg.near, cfg.far);
      const rig = cfg.orbit === false ? null : new OrbitRig(cfg.orbit);
      if (rig) {
        rig.applyToCamera(camera);
      } else {
        camera.position.set(0, 2.2, 5.4);
        camera.lookAt(0, 0, 0);
      }

      const state: InternalThreeState = {
        renderer,
        scene,
        camera,
        canvas: ready.canvas,
        orbit: rig,
        raycaster: new THREE.Raycaster(),
        pointerVec: new THREE.Vector2(),
        size: ready.size,
        present: ready.present,
        invalidate: ready.invalidate,
      };
      threeRef.current = state;

      const cleanup = cfg.onSceneReady?.(buildSceneContext(state));
      sceneCleanupRef.current = typeof cleanup === 'function' ? cleanup : null;

      return () => {
        sceneCleanupRef.current?.();
        sceneCleanupRef.current = null;
        disposeThreeObject(scene);
        renderer.dispose();
        if (threeRef.current === state) {
          threeRef.current = null;
        }
      };
    },
    [buildSceneContext, mergedContextAttrs, orbitKey],
  );

  const handleResize = React.useCallback(
    (nextSize: CanvasSize) => {
      const st = threeRef.current;
      if (!st) return;
      st.size = nextSize;
      st.camera.aspect = Math.max(0.1, nextSize.width / Math.max(1, nextSize.height));
      st.camera.updateProjectionMatrix();
      st.renderer.setSize(nextSize.pixelWidth, nextSize.pixelHeight, false);
      propsRef.current.onResize?.(buildSceneContext(st));
    },
    [buildSceneContext],
  );

  const handleFrame = React.useCallback(
    (frame: CanvasFrameState) => {
      const st = threeRef.current;
      if (!st) return;
      st.size = frame.size;
      const stillDamping = st.orbit ? st.orbit.update(st.camera, frame.deltaSec) : false;
      propsRef.current.onFrame?.({
        ...buildSceneContext(st),
        timeSec: frame.timeSec,
        deltaSec: frame.deltaSec,
        frameIndex: frame.frameIndex,
      });
      if (!propsRef.current.manualRender) {
        st.renderer.render(st.scene, st.camera);
      }
      if (stillDamping) {
        frame.invalidate();
      }
    },
    [buildSceneContext],
  );

  const handlePointerDown = React.useCallback((event: CanvasPointerInfo) => {
    const st = threeRef.current;
    if (st?.orbit) {
      event.stopPropagation();
      event.raw.setPointerCapture();
      st.orbit.onPointerDown(event.x, event.y);
    }
    propsRef.current.onPointerDown?.(event);
  }, []);

  const handlePointerMove = React.useCallback((event: CanvasPointerInfo) => {
    const st = threeRef.current;
    if (st?.orbit && st.orbit.onPointerMove(event.x, event.y)) {
      event.stopPropagation();
      st.invalidate();
    }
    propsRef.current.onPointerMove?.(event);
  }, []);

  const handlePointerUp = React.useCallback((event: CanvasPointerInfo) => {
    const st = threeRef.current;
    if (st?.orbit) {
      event.raw.releasePointerCapture();
      const result = st.orbit.onPointerUp(event.x, event.y, event.rect.width, event.rect.height);
      if (result.isTap && propsRef.current.onTap) {
        st.pointerVec.set(result.ndcX, result.ndcY);
        st.raycaster.setFromCamera(st.pointerVec, st.camera);
        propsRef.current.onTap({
          ndcX: result.ndcX,
          ndcY: result.ndcY,
          u: result.u,
          v: result.v,
          raycaster: st.raycaster,
          scene: st.scene,
          camera: st.camera,
        });
      }
    } else if (st && propsRef.current.onTap) {
      st.pointerVec.set(event.ndcX, event.ndcY);
      st.raycaster.setFromCamera(st.pointerVec, st.camera);
      propsRef.current.onTap({
        ndcX: event.ndcX,
        ndcY: event.ndcY,
        u: event.u,
        v: event.v,
        raycaster: st.raycaster,
        scene: st.scene,
        camera: st.camera,
      });
    }
    propsRef.current.onPointerUp?.(event);
  }, []);

  const handlePointerCancel = React.useCallback(() => {
    threeRef.current?.orbit?.onPointerCancel();
    propsRef.current.onPointerCancel?.();
  }, []);

  const handleWheel = React.useCallback((event: HostSurfaceWheelEvent) => {
    const st = threeRef.current;
    if (st?.orbit) {
      event.preventDefault();
      event.stopPropagation?.();
      if (st.orbit.onWheel(event.deltaY, event.deltaMode)) {
        st.invalidate();
      }
    }
    propsRef.current.onWheel?.(event);
  }, []);

  return (
    <Canvas
      {...canvasProps}
      context="webgl2"
      contextAttributes={mergedContextAttrs}
      preventWheelScroll={canvasProps.preventWheelScroll ?? orbit !== false}
      onReady={handleReady}
      onResize={handleResize}
      onFrame={handleFrame}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerCancel}
      onWheel={handleWheel}
    />
  );
}
