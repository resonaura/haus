/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import * as THREE from 'three';
import type { SpeakerFormFactor } from './layout.js';
import type { SpeakerAssetPool } from './speaker-mesh.js';

export interface BuiltSpeakerCabinet {
  readonly cabinet: THREE.Group;
  readonly woofers: readonly THREE.Group[];
  readonly waveZ: number;
}

/**
 * Constructs the speaker cabinet sub-hierarchy (enclosure, acoustic baffle, woofer drivers,
 * tweeter waveguide, and status LED) reusing geometries and shared materials from `pool`.
 */
export function buildSpeakerCabinet(
  pool: SpeakerAssetPool,
  form: SpeakerFormFactor,
  bodyMat: THREE.MeshStandardMaterial,
  accentMat: THREE.MeshStandardMaterial,
): BuiltSpeakerCabinet {
  const cabinet = new THREE.Group();
  const woofers: THREE.Group[] = [];
  let waveZ = 0.2;

  const addWoofer = (x: number, y: number, z: number, scale = 1) => {
    const surround = new THREE.Mesh(pool.wooferSurround, pool.surroundMat);
    surround.position.set(x, y, z);
    surround.scale.setScalar(scale);
    cabinet.add(surround);

    const driver = new THREE.Group();
    driver.position.set(x, y, z);
    driver.scale.setScalar(scale);
    driver.userData.baseZ = z;
    const cone = new THREE.Mesh(pool.wooferCone, pool.coneMat);
    cone.position.z = -0.014;
    const cap = new THREE.Mesh(pool.wooferCap, pool.metalMat);
    cap.position.z = -0.012;
    driver.add(cone, cap);
    cabinet.add(driver);
    woofers.push(driver);
  };

  const addTweeter = (x: number, y: number, z: number, scale = 1) => {
    const ring = new THREE.Mesh(pool.tweeterRing, pool.metalMat);
    ring.position.set(x, y, z);
    ring.scale.setScalar(scale);
    const dome = new THREE.Mesh(pool.tweeterDome, pool.tweeterMat);
    dome.position.set(x, y, z + 0.002);
    dome.scale.setScalar(scale);
    cabinet.add(ring, dome);
  };

  if (form === 'pod') {
    const body = new THREE.Mesh(pool.podBody, bodyMat);
    const crown = new THREE.Mesh(pool.podCrown, bodyMat);
    crown.position.y = 0.095;
    crown.scale.set(1, 0.42, 1);
    const topDisc = new THREE.Mesh(pool.podTopDisc, pool.baffleMat);
    topDisc.position.y = 0.15;
    const foot = new THREE.Mesh(pool.podFoot, pool.metalMat);
    foot.position.y = -0.125;
    const topGlow = new THREE.Mesh(pool.waveRing, accentMat);
    topGlow.rotation.x = Math.PI / 2;
    topGlow.position.y = 0.16;
    topGlow.scale.setScalar(0.46);
    const frontPulse = new THREE.Group();
    frontPulse.position.set(0, 0.02, 0.15);
    frontPulse.userData.baseZ = 0.15;
    woofers.push(frontPulse);
    cabinet.add(body, crown, topDisc, foot, topGlow, frontPulse);
    waveZ = 0.19;
  } else if (form === 'center') {
    cabinet.add(new THREE.Mesh(pool.centerBody, bodyMat));
    const baffle = new THREE.Mesh(pool.centerBaffle, pool.baffleMat);
    baffle.position.z = 0.132;
    cabinet.add(baffle);
    addWoofer(-0.22, 0, 0.148, 0.72);
    addWoofer(0.22, 0, 0.148, 0.72);
    addTweeter(0, 0, 0.15, 0.88);
    const led = new THREE.Mesh(pool.ledPill, accentMat);
    led.position.set(0, 0.1, 0.146);
    cabinet.add(led);
    waveZ = 0.18;
  } else if (form === 'subwoofer') {
    cabinet.add(new THREE.Mesh(pool.subBody, bodyMat));
    const baffle = new THREE.Mesh(pool.subBaffle, pool.baffleMat);
    baffle.position.z = 0.262;
    const port = new THREE.Mesh(pool.subPort, pool.surroundMat);
    port.position.set(0, -0.215, 0.262);
    cabinet.add(baffle, port);
    addWoofer(0, 0.03, 0.282, 1.62);
    const led = new THREE.Mesh(pool.ledPill, accentMat);
    led.position.set(0, 0.23, 0.276);
    cabinet.add(led);
    waveZ = 0.34;
  } else if (form === 'height') {
    const pod = new THREE.Mesh(pool.heightBody, bodyMat);
    pod.rotation.x = Math.PI / 2;
    cabinet.add(pod);
    addWoofer(0, 0, 0.11, 0.9);
    const led = new THREE.Mesh(pool.ledPill, accentMat);
    led.position.set(0, 0.13, 0.085);
    led.scale.set(0.65, 1, 1);
    cabinet.add(led);
    waveZ = 0.16;
  } else if (form === 'soundbar') {
    cabinet.add(new THREE.Mesh(pool.soundbarBody, bodyMat));
    const baffle = new THREE.Mesh(pool.soundbarBaffle, pool.baffleMat);
    baffle.position.z = 0.076;
    cabinet.add(baffle);
    for (const xOff of [-0.41, -0.17, 0.17, 0.41]) {
      addWoofer(xOff, 0, 0.09, 0.41);
    }
    addTweeter(0, 0, 0.092, 0.68);
    const led = new THREE.Mesh(pool.ledPill, accentMat);
    led.position.set(0, 0.052, 0.088);
    led.scale.set(1.9, 0.85, 1);
    cabinet.add(led);
    waveZ = 0.14;
  } else if (form === 'tower') {
    cabinet.add(new THREE.Mesh(pool.towerBody, bodyMat));
    const baffle = new THREE.Mesh(pool.towerBaffle, pool.baffleMat);
    baffle.position.z = 0.162;
    cabinet.add(baffle);
    addTweeter(0, 0.37, 0.18, 0.92);
    addWoofer(0, 0.11, 0.18, 0.9);
    addWoofer(0, -0.18, 0.18, 0.98);
    const led = new THREE.Mesh(pool.ledPill, accentMat);
    led.position.set(0, 0.49, 0.178);
    cabinet.add(led);
    waveZ = 0.22;
  } else if (form === 'hub') {
    cabinet.add(new THREE.Mesh(pool.hubBody, bodyMat));
    const cap = new THREE.Mesh(pool.hubCap, pool.baffleMat);
    cap.position.y = 0.128;
    cabinet.add(cap);
    const ring = new THREE.Mesh(pool.waveRing, accentMat);
    ring.rotation.x = Math.PI / 2;
    ring.position.y = 0.145;
    ring.scale.setScalar(0.8);
    cabinet.add(ring);
    waveZ = 0.24;
  } else {
    cabinet.add(new THREE.Mesh(pool.monitorBody, bodyMat));
    const trim = new THREE.Mesh(pool.monitorTrim, pool.metalMat);
    trim.position.z = 0.135;
    const baffle = new THREE.Mesh(pool.monitorBaffle, pool.baffleMat);
    baffle.position.z = 0.148;
    cabinet.add(trim, baffle);
    addTweeter(0, 0.13, 0.166, 0.94);
    addWoofer(0, -0.072, 0.166, 0.94);
    const led = new THREE.Mesh(pool.ledPill, accentMat);
    led.position.set(0, 0.222, 0.165);
    cabinet.add(led);
    waveZ = 0.21;
  }

  return { cabinet, woofers, waveZ };
}
