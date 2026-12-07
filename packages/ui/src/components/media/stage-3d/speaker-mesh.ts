/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import * as THREE from 'three';
import type { SpeakerFormFactor } from './layout.js';
import { buildSpeakerCabinet } from './speaker-cabinets.js';
import type { StagePalette } from './theme-palette.js';

export type { StagePalette } from './theme-palette.js';
export { deriveStagePalette } from './theme-palette.js';

export interface SpeakerVisualState {
  readonly selected: boolean;
  readonly active: boolean;
  readonly assigned: boolean;
  readonly accent?: 'primary' | 'success' | 'critical';
}

export interface SpeakerRigHandle {
  readonly id: string;
  readonly form: SpeakerFormFactor;
  readonly group: THREE.Group;
  readonly hitMesh: THREE.Mesh;
  setVisualState(state: SpeakerVisualState): void;
  setAcousticExcursion(level01: number, wavePhase01: number): void;
  disposeInstance(): void;
}

/**
 * Shared low-poly procedural geometry & material pool for realistic 3D speaker models.
 * Reuses all geometries across instances so a full 7.1.4 cinema room stays < 8,500 tris.
 */
export class SpeakerAssetPool {
  readonly palette: StagePalette;
  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly sharedMaterials: THREE.Material[] = [];

  readonly monitorBody: THREE.BoxGeometry;
  readonly monitorTrim: THREE.BoxGeometry;
  readonly monitorBaffle: THREE.BoxGeometry;
  readonly podBody: THREE.CylinderGeometry;
  readonly podCrown: THREE.SphereGeometry;
  readonly podTopDisc: THREE.CylinderGeometry;
  readonly podFoot: THREE.CylinderGeometry;
  readonly centerBody: THREE.BoxGeometry;
  readonly centerBaffle: THREE.BoxGeometry;
  readonly subBody: THREE.BoxGeometry;
  readonly subBaffle: THREE.BoxGeometry;
  readonly subPort: THREE.BoxGeometry;
  readonly heightBody: THREE.CylinderGeometry;
  readonly soundbarBody: THREE.BoxGeometry;
  readonly soundbarBaffle: THREE.BoxGeometry;
  readonly towerBody: THREE.BoxGeometry;
  readonly towerBaffle: THREE.BoxGeometry;
  readonly towerPlinth: THREE.BoxGeometry;
  readonly hubBody: THREE.CylinderGeometry;
  readonly hubCap: THREE.CylinderGeometry;

  readonly wooferSurround: THREE.TorusGeometry;
  readonly wooferCone: THREE.CylinderGeometry;
  readonly wooferCap: THREE.SphereGeometry;
  readonly tweeterRing: THREE.TorusGeometry;
  readonly tweeterDome: THREE.SphereGeometry;
  readonly standPole: THREE.CylinderGeometry;
  readonly standBase: THREE.CylinderGeometry;
  readonly standPlate: THREE.BoxGeometry;
  readonly ledPill: THREE.BoxGeometry;
  readonly shadowCore: THREE.CircleGeometry;
  readonly shadowPenumbra: THREE.CircleGeometry;
  readonly floorHalo: THREE.RingGeometry;
  readonly waveRing: THREE.TorusGeometry;
  readonly hitSphere: THREE.SphereGeometry;

  readonly baffleMat: THREE.MeshStandardMaterial;
  readonly fabricMat: THREE.MeshStandardMaterial;
  readonly surroundMat: THREE.MeshStandardMaterial;
  readonly coneMat: THREE.MeshStandardMaterial;
  readonly metalMat: THREE.MeshStandardMaterial;
  readonly tweeterMat: THREE.MeshStandardMaterial;
  readonly shadowCoreMat: THREE.MeshBasicMaterial;
  readonly shadowPenumbraMat: THREE.MeshBasicMaterial;
  readonly dropLineMat: THREE.LineBasicMaterial;
  readonly hitMat: THREE.MeshBasicMaterial;

  constructor(palette: StagePalette) {
    this.palette = palette;
    const trackGeo = <T extends THREE.BufferGeometry>(g: T): T => {
      this.geometries.push(g);
      return g;
    };
    const trackMat = <T extends THREE.Material>(m: T): T => {
      this.sharedMaterials.push(m);
      return m;
    };

    // Bookshelf studio monitor
    this.monitorBody = trackGeo(new THREE.BoxGeometry(0.35, 0.5, 0.31));
    this.monitorTrim = trackGeo(new THREE.BoxGeometry(0.365, 0.515, 0.025));
    this.monitorBaffle = trackGeo(new THREE.BoxGeometry(0.31, 0.46, 0.03));

    // Compact mono smart speaker pod (HomePod / Nest Audio silhouette)
    this.podBody = trackGeo(new THREE.CylinderGeometry(0.145, 0.155, 0.23, 28));
    this.podCrown = trackGeo(
      new THREE.SphereGeometry(0.145, 24, 12, 0, Math.PI * 2, 0, Math.PI * 0.42),
    );
    this.podTopDisc = trackGeo(new THREE.CylinderGeometry(0.105, 0.105, 0.014, 24));
    this.podFoot = trackGeo(new THREE.CylinderGeometry(0.125, 0.132, 0.024, 24));

    // Horizontal MTM center speaker
    this.centerBody = trackGeo(new THREE.BoxGeometry(0.76, 0.24, 0.28));
    this.centerBaffle = trackGeo(new THREE.BoxGeometry(0.72, 0.2, 0.03));

    // Floor subwoofer with bass reflex port
    this.subBody = trackGeo(new THREE.BoxGeometry(0.56, 0.54, 0.54));
    this.subBaffle = trackGeo(new THREE.BoxGeometry(0.5, 0.48, 0.03));
    this.subPort = trackGeo(new THREE.BoxGeometry(0.32, 0.035, 0.04));

    // Ceiling height / Atmos pod
    this.heightBody = trackGeo(new THREE.CylinderGeometry(0.16, 0.19, 0.21, 22));

    // Low-profile soundbar
    this.soundbarBody = trackGeo(new THREE.BoxGeometry(1.16, 0.125, 0.165));
    this.soundbarBaffle = trackGeo(new THREE.BoxGeometry(1.1, 0.095, 0.025));

    // Floorstanding tower
    this.towerBody = trackGeo(new THREE.BoxGeometry(0.33, 1.1, 0.34));
    this.towerBaffle = trackGeo(new THREE.BoxGeometry(0.29, 1.04, 0.03));
    this.towerPlinth = trackGeo(new THREE.BoxGeometry(0.42, 0.036, 0.42));

    // Hub acoustic cylinder
    this.hubBody = trackGeo(new THREE.CylinderGeometry(0.2, 0.22, 0.24, 26));
    this.hubCap = trackGeo(new THREE.CylinderGeometry(0.185, 0.185, 0.022, 26));

    // Drivers & hardware
    this.wooferSurround = trackGeo(new THREE.TorusGeometry(0.108, 0.017, 10, 24));
    this.wooferCone = trackGeo(new THREE.CylinderGeometry(0.102, 0.035, 0.045, 22, 1, true));
    this.wooferCone.rotateX(Math.PI / 2);
    this.wooferCap = trackGeo(
      new THREE.SphereGeometry(0.035, 14, 10, 0, Math.PI * 2, 0, Math.PI / 2),
    );
    this.wooferCap.rotateX(Math.PI / 2);

    this.tweeterRing = trackGeo(new THREE.TorusGeometry(0.046, 0.008, 8, 20));
    this.tweeterDome = trackGeo(
      new THREE.SphereGeometry(0.031, 12, 8, 0, Math.PI * 2, 0, Math.PI / 2),
    );
    this.tweeterDome.rotateX(Math.PI / 2);

    this.standPole = trackGeo(new THREE.CylinderGeometry(0.022, 0.027, 1, 14));
    this.standBase = trackGeo(new THREE.CylinderGeometry(0.2, 0.22, 0.024, 24));
    this.standPlate = trackGeo(new THREE.BoxGeometry(0.32, 0.02, 0.28));
    this.ledPill = trackGeo(new THREE.BoxGeometry(0.085, 0.013, 0.013));

    // Soft grounded floor contact shadows (zero shadow-map GPU pass cost)
    this.shadowCore = trackGeo(new THREE.CircleGeometry(0.28, 28));
    this.shadowCore.rotateX(-Math.PI / 2);
    this.shadowPenumbra = trackGeo(new THREE.CircleGeometry(0.42, 28));
    this.shadowPenumbra.rotateX(-Math.PI / 2);

    this.floorHalo = trackGeo(new THREE.RingGeometry(0.24, 0.31, 32));
    this.floorHalo.rotateX(-Math.PI / 2);
    this.waveRing = trackGeo(new THREE.TorusGeometry(0.18, 0.009, 8, 28));
    this.hitSphere = trackGeo(new THREE.SphereGeometry(0.46, 10, 8));

    this.baffleMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: this.palette.baffleColor,
        roughness: 0.74,
        metalness: 0.14,
      }),
    );
    this.fabricMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: this.palette.fabricColor,
        roughness: 0.92,
        metalness: 0.04,
      }),
    );
    this.surroundMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: this.palette.isDark ? 0x0b0b0d : 0x1e1e22,
        roughness: 0.88,
        metalness: 0.05,
      }),
    );
    this.coneMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: this.palette.coneColor,
        roughness: 0.38,
        metalness: 0.34,
        side: THREE.DoubleSide,
      }),
    );
    this.metalMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: this.palette.metalColor,
        roughness: 0.26,
        metalness: 0.82,
      }),
    );
    this.tweeterMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: this.palette.isDark ? 0x26282e : 0x383a42,
        roughness: 0.22,
        metalness: 0.68,
      }),
    );
    this.shadowCoreMat = trackMat(
      new THREE.MeshBasicMaterial({
        color: this.palette.shadowColor,
        transparent: true,
        opacity: this.palette.isDark ? 0.42 : 0.2,
        depthWrite: false,
      }),
    );
    this.shadowPenumbraMat = trackMat(
      new THREE.MeshBasicMaterial({
        color: this.palette.shadowColor,
        transparent: true,
        opacity: this.palette.isDark ? 0.18 : 0.09,
        depthWrite: false,
      }),
    );
    this.dropLineMat = trackMat(
      new THREE.LineBasicMaterial({
        color: this.palette.ringColor,
        transparent: true,
        opacity: 0.52,
      }),
    );
    this.hitMat = trackMat(new THREE.MeshBasicMaterial({ visible: false }));
  }

  createSpeaker(
    id: string,
    form: SpeakerFormFactor,
    position: readonly [number, number, number],
    aimTarget: THREE.Vector3,
  ): SpeakerRigHandle {
    const group = new THREE.Group();
    group.position.set(position[0], position[1], position[2]);

    const bodyMat = new THREE.MeshStandardMaterial({
      color: this.palette.cabinetAssigned,
      roughness: form === 'pod' ? 0.86 : 0.42,
      metalness: form === 'pod' ? 0.06 : 0.24,
      transparent: true,
      opacity: 1,
    });
    const accentMat = new THREE.MeshStandardMaterial({
      color: this.palette.accentPrimary,
      emissive: this.palette.accentPrimary,
      emissiveIntensity: 0.85,
      roughness: 0.22,
      metalness: 0.18,
    });
    const haloMat = new THREE.MeshBasicMaterial({
      color: this.palette.accentPrimary,
      transparent: true,
      opacity: 0.24,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const waveMat = new THREE.MeshBasicMaterial({
      color: this.palette.accentPrimary,
      transparent: true,
      opacity: 0,
      depthWrite: false,
    });

    const { cabinet, woofers, waveZ } = buildSpeakerCabinet(this, form, bodyMat, accentMat);
    const instanceGeos: THREE.BufferGeometry[] = [];

    const worldAim = aimTarget.clone().sub(group.position);
    if (form !== 'hub') {
      if (form === 'height') {
        cabinet.lookAt(worldAim);
      } else {
        cabinet.rotation.y = Math.atan2(worldAim.x, worldAim.z);
      }
    }
    group.add(cabinet);

    const waveRing = new THREE.Mesh(this.waveRing, waveMat);
    waveRing.position.set(0, 0, waveZ);
    cabinet.add(waveRing);

    // Stands, plinths, ceiling drop-lines, and soft grounded floor contact shadows
    const floorY = -position[1];
    const addContactShadow = (sx: number, sz: number) => {
      const penumbra = new THREE.Mesh(this.shadowPenumbra, this.shadowPenumbraMat);
      penumbra.position.y = floorY + 0.005;
      penumbra.scale.set(sx, 1, sz);
      const core = new THREE.Mesh(this.shadowCore, this.shadowCoreMat);
      core.position.y = floorY + 0.007;
      core.scale.set(sx, 1, sz);
      group.add(penumbra, core);
    };

    if (form === 'height') {
      const lineGeo = new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(0, -0.14, 0),
        new THREE.Vector3(0, floorY + 0.015, 0),
      ]);
      instanceGeos.push(lineGeo);
      group.add(new THREE.Line(lineGeo, this.dropLineMat));
      addContactShadow(0.7, 0.7);
    } else if ((form === 'monitor' || form === 'pod' || form === 'hub') && position[1] > 0.35) {
      const topOffset = form === 'pod' ? 0.14 : form === 'hub' ? 0.13 : 0.26;
      const poleHeight = Math.max(0.1, position[1] - topOffset);
      const pole = new THREE.Mesh(this.standPole, this.metalMat);
      pole.scale.set(1, poleHeight, 1);
      pole.position.y = floorY + poleHeight / 2;
      const plate = new THREE.Mesh(this.standPlate, this.baffleMat);
      plate.scale.set(form === 'pod' ? 0.72 : 0.92, 1, form === 'pod' ? 0.72 : 0.92);
      plate.position.y = -topOffset;
      const base = new THREE.Mesh(this.standBase, this.baffleMat);
      base.position.y = floorY + 0.012;
      group.add(pole, plate, base);
      addContactShadow(0.95, 0.95);
    } else if (form === 'tower') {
      const plinth = new THREE.Mesh(this.towerPlinth, this.baffleMat);
      plinth.position.y = floorY + 0.02;
      group.add(plinth);
      addContactShadow(1.15, 1.15);
    } else if (form === 'subwoofer') {
      addContactShadow(1.55, 1.55);
    } else if (form === 'soundbar') {
      addContactShadow(2.1, 0.75);
    } else {
      addContactShadow(1.25, 0.85);
    }

    const halo = new THREE.Mesh(this.floorHalo, haloMat);
    halo.position.y = floorY + 0.012;
    if (form === 'soundbar') halo.scale.set(2.2, 1, 0.85);
    else if (form === 'subwoofer') halo.scale.setScalar(1.38);
    else if (form === 'center') halo.scale.set(1.5, 1, 0.88);
    group.add(halo);

    const hitMesh = new THREE.Mesh(this.hitSphere, this.hitMat);
    hitMesh.userData.pickId = id;
    if (form === 'soundbar') hitMesh.scale.set(1.6, 0.85, 0.9);
    else if (form === 'tower') hitMesh.scale.set(0.95, 1.5, 0.95);
    group.add(hitMesh);

    const resolveAccentHex = (
      accent: SpeakerVisualState['accent'],
      assigned: boolean,
      selected: boolean,
    ) => {
      if (accent === 'critical') return this.palette.accentCritical;
      if (accent === 'success') return this.palette.accentSuccess;
      if (accent === 'primary') return this.palette.accentPrimary;
      if (selected) return this.palette.accentPrimary;
      return assigned ? this.palette.accentSuccess : this.palette.ringColor;
    };

    return {
      id,
      form,
      group,
      hitMesh,
      setVisualState: ({ selected, active, assigned, accent }) => {
        const accentHex = resolveAccentHex(accent, assigned || active, selected);
        bodyMat.color.setHex(
          assigned || active || selected ? this.palette.cabinetAssigned : this.palette.cabinetIdle,
        );
        bodyMat.opacity = assigned || active || selected ? 1 : this.palette.isDark ? 0.56 : 0.52;
        accentMat.color.setHex(accentHex);
        accentMat.emissive.setHex(accentHex);
        accentMat.emissiveIntensity = selected ? 1.45 : active ? 1.05 : assigned ? 0.75 : 0.18;
        haloMat.color.setHex(accentHex);
        haloMat.opacity = selected ? 0.75 : active ? 0.42 : assigned ? 0.24 : 0.08;
        waveMat.color.setHex(accentHex);
        const haloScale = selected ? 1.14 : active ? 1.04 : 1.0;
        if (form === 'soundbar') halo.scale.set(2.2 * haloScale, 1, 0.85 * haloScale);
        else if (form === 'subwoofer') halo.scale.setScalar(1.38 * haloScale);
        else if (form === 'center') halo.scale.set(1.5 * haloScale, 1, 0.88 * haloScale);
        else halo.scale.setScalar(haloScale);
      },
      setAcousticExcursion: (level01, wavePhase01) => {
        const excursion = Math.max(0, Math.min(1, level01));
        for (const driver of woofers) {
          const baseZ = typeof driver.userData.baseZ === 'number' ? driver.userData.baseZ : 0.16;
          driver.position.z = baseZ + excursion * 0.032;
        }
        if (wavePhase01 > 0.001 && excursion > 0.02) {
          const p = wavePhase01 % 1;
          const s = 0.88 + p * 2.15;
          waveRing.scale.setScalar(s);
          waveRing.position.z = waveZ + p * 0.44;
          waveMat.opacity = (1 - p) * Math.min(0.88, 0.36 + excursion * 0.62);
        } else {
          waveMat.opacity = 0;
        }
      },
      disposeInstance: () => {
        bodyMat.dispose();
        accentMat.dispose();
        haloMat.dispose();
        waveMat.dispose();
        for (const g of instanceGeos) g.dispose();
      },
    };
  }

  dispose(): void {
    for (const g of this.geometries) g.dispose();
    for (const m of this.sharedMaterials) m.dispose();
  }
}
