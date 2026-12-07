/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import * as THREE from 'three';
import type { StagePalette } from './theme-palette.js';

export interface StudioRoomElements {
  readonly root: THREE.Group;
  readonly listenerTarget: THREE.Vector3;
  readonly voiceBeaconRing?: THREE.Mesh;
  readonly voiceBeaconMat?: THREE.MeshBasicMaterial;
  dispose(): void;
}

function appendCircleSegments(
  points: THREE.Vector3[],
  radius: number,
  segments: number,
  y: number,
) {
  for (let i = 0; i < segments; i++) {
    const a0 = (i / segments) * Math.PI * 2;
    const a1 = ((i + 1) / segments) * Math.PI * 2;
    points.push(
      new THREE.Vector3(Math.cos(a0) * radius, y, Math.sin(a0) * radius),
      new THREE.Vector3(Math.cos(a1) * radius, y, Math.sin(a1) * radius),
    );
  }
}

/**
 * Creates balanced neutral studio lighting tailored to both dark and light themes
 * so materials keep the active theme's true chromatic character (zero forced blue cast).
 */
export function buildStudioLightingGroup(palette: StagePalette): THREE.Group {
  const lights = new THREE.Group();
  const isDark = palette.isDark;

  const hemi = new THREE.HemisphereLight(
    isDark ? 0xf2f4f8 : 0xffffff,
    palette.floorColor,
    isDark ? 1.08 : 1.38,
  );
  lights.add(hemi);

  const key = new THREE.DirectionalLight(0xfff9f2, isDark ? 1.75 : 1.45);
  key.position.set(3.8, 6.4, 4.4);
  lights.add(key);

  const rim = new THREE.DirectionalLight(isDark ? 0xeaecef : 0xeef2f7, isDark ? 0.44 : 0.42);
  rim.position.set(-4.6, 3.6, -3.4);
  lights.add(rim);

  const fill = new THREE.DirectionalLight(0xffffff, isDark ? 0.48 : 0.62);
  fill.position.set(0.2, 2.8, -5.2);
  lights.add(fill);

  return lights;
}

/**
 * Legacy helper retained for callers that attach lighting directly once.
 */
export function installStudioLighting(scene: THREE.Scene, isDark: boolean): void {
  const hemi = new THREE.HemisphereLight(
    isDark ? 0xf2f4f8 : 0xffffff,
    isDark ? 0x161618 : 0xdadce2,
    isDark ? 1.05 : 1.35,
  );
  const key = new THREE.DirectionalLight(0xfff9f2, isDark ? 1.7 : 1.45);
  key.position.set(3.8, 6.4, 4.4);
  const fill = new THREE.DirectionalLight(0xffffff, isDark ? 0.48 : 0.6);
  fill.position.set(-3.2, 3.2, -4.0);
  scene.add(hemi, key, fill);
}

/**
 * Builds a realistic minimalist architectural listening room:
 * - Subtle acoustic floor stage disc matching the active Haus theme surface
 * - Crisp calibration distance rings & cardinal axis guides in one single draw call
 * - Media console + floating cinema display for Surround layouts (grounding center/soundbar speakers)
 * - Sculpted 3-cushion minimalist listening sofa with armrests & floor contact shadow
 */
export function buildStudioRoom(
  palette: StagePalette,
  options: {
    readonly variant: 'surround' | 'stereo' | 'overview' | 'intercom';
    readonly stereoPositions?: readonly [
      readonly [number, number, number],
      readonly [number, number, number],
    ];
    readonly intercomTargets?: ReadonlyArray<readonly [number, number, number]>;
  },
): StudioRoomElements {
  const root = new THREE.Group();
  const geos: THREE.BufferGeometry[] = [];
  const mats: THREE.Material[] = [];
  const listenerTarget = new THREE.Vector3(0, 0.84, options.variant === 'stereo' ? 0.56 : 0.08);

  const trackGeo = <T extends THREE.BufferGeometry>(g: T): T => {
    geos.push(g);
    return g;
  };
  const trackMat = <T extends THREE.Material>(m: T): T => {
    mats.push(m);
    return m;
  };

  // Subtle architectural floor stage disc + outer trim edge
  const floorGeo = trackGeo(new THREE.CircleGeometry(3.55, 56));
  floorGeo.rotateX(-Math.PI / 2);
  const floorMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: palette.floorColor,
      roughness: 0.92,
      metalness: 0.04,
    }),
  );
  const floor = new THREE.Mesh(floorGeo, floorMat);
  floor.position.y = 0;
  root.add(floor);

  // Merged concentric distance rings + cardinal axes in ONE single LineSegments draw call.
  const ringPts: THREE.Vector3[] = [];
  appendCircleSegments(ringPts, 1.15, 52, 0.004);
  appendCircleSegments(ringPts, 2.15, 64, 0.004);
  appendCircleSegments(ringPts, 3.18, 72, 0.004);
  ringPts.push(
    new THREE.Vector3(-3.18, 0.004, 0),
    new THREE.Vector3(3.18, 0.004, 0),
    new THREE.Vector3(0, 0.004, -3.18),
    new THREE.Vector3(0, 0.004, 3.18),
  );
  const ringsGeo = trackGeo(new THREE.BufferGeometry().setFromPoints(ringPts));
  const ringsMat = trackMat(
    new THREE.LineBasicMaterial({
      color: palette.gridColor,
      transparent: true,
      opacity: palette.isDark ? 0.58 : 0.52,
    }),
  );
  root.add(new THREE.LineSegments(ringsGeo, ringsMat));

  // Front architectural media console & cinema screen for Surround layout orientation.
  if (options.variant === 'surround') {
    const consoleGeo = trackGeo(new THREE.BoxGeometry(2.1, 0.34, 0.44));
    const consoleTopGeo = trackGeo(new THREE.BoxGeometry(2.14, 0.03, 0.46));
    const consoleShadowGeo = trackGeo(new THREE.PlaneGeometry(2.35, 0.65));
    consoleShadowGeo.rotateX(-Math.PI / 2);
    const frameGeo = trackGeo(new THREE.BoxGeometry(2.18, 1.02, 0.045));
    const glassGeo = trackGeo(new THREE.PlaneGeometry(2.06, 0.91));

    const consoleMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: palette.woodConsoleColor,
        roughness: 0.72,
        metalness: 0.08,
      }),
    );
    const consoleTopMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: palette.cabinetIdle,
        roughness: 0.45,
        metalness: 0.25,
      }),
    );
    const shadowMat = trackMat(
      new THREE.MeshBasicMaterial({
        color: palette.shadowColor,
        transparent: true,
        opacity: palette.isDark ? 0.32 : 0.14,
        depthWrite: false,
      }),
    );
    const frameMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: palette.screenFrameColor,
        roughness: 0.34,
        metalness: 0.52,
      }),
    );
    const glassMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: palette.screenGlassColor,
        emissive: palette.screenGlassColor,
        emissiveIntensity: palette.isDark ? 0.06 : 0.02,
        roughness: 0.16,
        metalness: 0.28,
      }),
    );

    const mediaConsole = new THREE.Mesh(consoleGeo, consoleMat);
    mediaConsole.position.set(0, 0.22, -2.3);
    const consoleTop = new THREE.Mesh(consoleTopGeo, consoleTopMat);
    consoleTop.position.set(0, 0.405, -2.3);
    const consoleShadow = new THREE.Mesh(consoleShadowGeo, shadowMat);
    consoleShadow.position.set(0, 0.005, -2.3);
    const screen = new THREE.Mesh(frameGeo, frameMat);
    screen.position.set(0, 1.32, -2.54);
    const glass = new THREE.Mesh(glassGeo, glassMat);
    glass.position.set(0, 1.32, -2.51);
    root.add(consoleShadow, mediaConsole, consoleTop, screen, glass);
  }

  // Equilateral 60° stereo acoustic imaging triangle lines.
  if (options.variant === 'stereo' && options.stereoPositions) {
    const [leftPos, rightPos] = options.stereoPositions;
    const triPts = [
      new THREE.Vector3(leftPos[0], 0.018, leftPos[2]),
      new THREE.Vector3(rightPos[0], 0.018, rightPos[2]),
      new THREE.Vector3(rightPos[0], 0.018, rightPos[2]),
      new THREE.Vector3(listenerTarget.x, 0.018, listenerTarget.z),
      new THREE.Vector3(listenerTarget.x, 0.018, listenerTarget.z),
      new THREE.Vector3(leftPos[0], 0.018, leftPos[2]),
    ];
    const triGeo = trackGeo(new THREE.BufferGeometry().setFromPoints(triPts));
    const triMat = trackMat(
      new THREE.LineBasicMaterial({
        color: palette.accentPrimary,
        transparent: true,
        opacity: 0.52,
      }),
    );
    root.add(new THREE.LineSegments(triGeo, triMat));
  }

  let voiceBeaconRing: THREE.Mesh | undefined;
  let voiceBeaconMat: THREE.MeshBasicMaterial | undefined;

  if (options.variant === 'intercom') {
    const baseGeo = trackGeo(new THREE.CylinderGeometry(0.3, 0.34, 0.12, 26));
    const coreGeo = trackGeo(new THREE.SphereGeometry(0.14, 18, 14));
    const ringGeo = trackGeo(new THREE.TorusGeometry(0.44, 0.014, 10, 36));
    ringGeo.rotateX(Math.PI / 2);
    const baseMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: palette.cabinetAssigned,
        roughness: 0.36,
        metalness: 0.42,
      }),
    );
    const coreMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: palette.accentPrimary,
        emissive: palette.accentPrimary,
        emissiveIntensity: 0.65,
        roughness: 0.22,
        metalness: 0.28,
      }),
    );
    voiceBeaconMat = trackMat(
      new THREE.MeshBasicMaterial({
        color: palette.accentCritical,
        transparent: true,
        opacity: 0.28,
        depthWrite: false,
      }),
    );
    const base = new THREE.Mesh(baseGeo, baseMat);
    base.position.set(0, 0.06, 0);
    const core = new THREE.Mesh(coreGeo, coreMat);
    core.position.set(0, 0.28, 0);
    voiceBeaconRing = new THREE.Mesh(ringGeo, voiceBeaconMat);
    voiceBeaconRing.position.set(0, 0.04, 0);
    root.add(base, core, voiceBeaconRing);

    if (options.intercomTargets && options.intercomTargets.length > 0) {
      const arcPts: THREE.Vector3[] = [];
      for (const target of options.intercomTargets) {
        const steps = 10;
        for (let s = 0; s < steps; s++) {
          const t0 = s / steps;
          const t1 = (s + 1) / steps;
          arcPts.push(
            new THREE.Vector3(
              target[0] * t0,
              0.28 + Math.sin(t0 * Math.PI) * 0.42 + (target[1] - 0.28) * t0,
              target[2] * t0,
            ),
            new THREE.Vector3(
              target[0] * t1,
              0.28 + Math.sin(t1 * Math.PI) * 0.42 + (target[1] - 0.28) * t1,
              target[2] * t1,
            ),
          );
        }
      }
      const arcGeo = trackGeo(new THREE.BufferGeometry().setFromPoints(arcPts));
      const arcMat = trackMat(
        new THREE.LineBasicMaterial({
          color: palette.accentSuccess,
          transparent: true,
          opacity: 0.42,
        }),
      );
      root.add(new THREE.LineSegments(arcGeo, arcMat));
    }
  } else {
    // Sculpted minimalist 3-cushion listening sofa with plinth, side armrests & contact shadow.
    const seatZ = listenerTarget.z;
    const sofaShadowGeo = trackGeo(new THREE.PlaneGeometry(1.32, 0.84));
    sofaShadowGeo.rotateX(-Math.PI / 2);
    const plinthGeo = trackGeo(new THREE.BoxGeometry(1.12, 0.09, 0.62));
    const cushionGeo = trackGeo(new THREE.BoxGeometry(0.32, 0.14, 0.54));
    const backCushionGeo = trackGeo(new THREE.BoxGeometry(0.32, 0.28, 0.14));
    const armGeo = trackGeo(new THREE.BoxGeometry(0.11, 0.28, 0.62));
    const spotRingGeo = trackGeo(new THREE.RingGeometry(0.68, 0.74, 40));
    spotRingGeo.rotateX(-Math.PI / 2);

    const sofaShadowMat = trackMat(
      new THREE.MeshBasicMaterial({
        color: palette.shadowColor,
        transparent: true,
        opacity: palette.isDark ? 0.34 : 0.14,
        depthWrite: false,
      }),
    );
    const plinthMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: palette.baffleColor,
        roughness: 0.62,
        metalness: 0.2,
      }),
    );
    const sofaMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: palette.sofaColor,
        roughness: 0.88,
        metalness: 0.04,
      }),
    );
    const cushionMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: palette.sofaCushionColor,
        roughness: 0.9,
        metalness: 0.03,
      }),
    );
    const spotMat = trackMat(
      new THREE.MeshBasicMaterial({
        color: palette.accentPrimary,
        transparent: true,
        opacity: 0.26,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
    );

    const sofaGroup = new THREE.Group();
    sofaGroup.position.set(0, 0, seatZ);

    const shadow = new THREE.Mesh(sofaShadowGeo, sofaShadowMat);
    shadow.position.y = 0.005;
    const plinth = new THREE.Mesh(plinthGeo, plinthMat);
    plinth.position.y = 0.075;
    sofaGroup.add(shadow, plinth);

    for (const x of [-0.33, 0, 0.33]) {
      const seat = new THREE.Mesh(cushionGeo, cushionMat);
      seat.position.set(x, 0.19, -0.02);
      const back = new THREE.Mesh(backCushionGeo, sofaMat);
      back.position.set(x, 0.38, 0.22);
      back.rotation.x = -0.14;
      sofaGroup.add(seat, back);
    }
    for (const x of [-0.545, 0.545]) {
      const arm = new THREE.Mesh(armGeo, sofaMat);
      arm.position.set(x, 0.26, 0);
      sofaGroup.add(arm);
    }
    const spotRing = new THREE.Mesh(spotRingGeo, spotMat);
    spotRing.position.y = 0.009;
    sofaGroup.add(spotRing);

    root.add(sofaGroup);
  }

  return {
    root,
    listenerTarget,
    voiceBeaconRing,
    voiceBeaconMat,
    dispose: () => {
      for (const g of geos) g.dispose();
      for (const m of mats) m.dispose();
    },
  };
}
