/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import * as THREE from 'three';

export interface OrbitPreset {
  readonly azimuth: number;
  readonly polar: number;
  readonly radius: number;
  readonly target?: readonly [number, number, number];
}

export interface OrbitRigOptions {
  readonly azimuth?: number;
  readonly polar?: number;
  readonly radius?: number;
  readonly target?: readonly [number, number, number];
  readonly minPolar?: number;
  readonly maxPolar?: number;
  readonly minRadius?: number;
  readonly maxRadius?: number;
  readonly rotateSpeed?: number;
  readonly zoomSpeed?: number;
  readonly damping?: number;
  readonly enableRotate?: boolean;
  readonly enableZoom?: boolean;
  readonly tapThresholdPx?: number;
}

export interface OrbitPointerReleaseResult {
  readonly wasDragging: boolean;
  readonly isTap: boolean;
  readonly ndcX: number;
  readonly ndcY: number;
  readonly u: number;
  readonly v: number;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

/**
 * Platform-neutral spherical orbit camera controller for DOM, GPUIX, and React Native.
 * Handles mouse/touch drag orbiting, wheel/pinch zooming, tap-vs-drag disambiguation,
 * smooth preset transitions, and demand-render settlement detection.
 */
export class OrbitRig {
  private azimuth: number;
  private polar: number;
  private radius: number;
  private readonly target = new THREE.Vector3();

  private desiredAzimuth: number;
  private desiredPolar: number;
  private desiredRadius: number;
  private readonly desiredTarget = new THREE.Vector3();

  private readonly minPolar: number;
  private readonly maxPolar: number;
  private readonly minRadius: number;
  private readonly maxRadius: number;
  private readonly rotateSpeed: number;
  private readonly zoomSpeed: number;
  private readonly damping: number;
  private readonly enableRotate: boolean;
  private readonly enableZoom: boolean;
  private readonly tapThresholdPx: number;

  private pointerActive = false;
  private pointerStartX = 0;
  private pointerStartY = 0;
  private lastX = 0;
  private lastY = 0;
  private maxTravelPx = 0;

  constructor(options: OrbitRigOptions = {}) {
    this.minPolar = options.minPolar ?? 0.22;
    this.maxPolar = options.maxPolar ?? Math.PI * 0.48;
    this.minRadius = options.minRadius ?? 2.4;
    this.maxRadius = options.maxRadius ?? 14;
    this.rotateSpeed = options.rotateSpeed ?? 0.0075;
    this.zoomSpeed = options.zoomSpeed ?? 0.0022;
    this.damping = options.damping ?? 10;
    this.enableRotate = options.enableRotate ?? true;
    this.enableZoom = options.enableZoom ?? true;
    this.tapThresholdPx = options.tapThresholdPx ?? 7;

    this.azimuth = options.azimuth ?? 0.42;
    this.polar = clamp(options.polar ?? 1.02, this.minPolar, this.maxPolar);
    this.radius = clamp(options.radius ?? 6.2, this.minRadius, this.maxRadius);
    if (options.target) {
      this.target.set(options.target[0], options.target[1], options.target[2]);
    }
    this.desiredAzimuth = this.azimuth;
    this.desiredPolar = this.polar;
    this.desiredRadius = this.radius;
    this.desiredTarget.copy(this.target);
  }

  get isDragging(): boolean {
    return this.pointerActive && this.maxTravelPx >= this.tapThresholdPx;
  }

  setPreset(preset: OrbitPreset, immediate = false): void {
    this.desiredAzimuth = preset.azimuth;
    this.desiredPolar = clamp(preset.polar, this.minPolar, this.maxPolar);
    this.desiredRadius = clamp(preset.radius, this.minRadius, this.maxRadius);
    if (preset.target) {
      this.desiredTarget.set(preset.target[0], preset.target[1], preset.target[2]);
    }
    if (immediate) {
      this.azimuth = this.desiredAzimuth;
      this.polar = this.desiredPolar;
      this.radius = this.desiredRadius;
      this.target.copy(this.desiredTarget);
    }
  }

  onPointerDown(x: number, y: number): void {
    this.pointerActive = true;
    this.pointerStartX = x;
    this.pointerStartY = y;
    this.lastX = x;
    this.lastY = y;
    this.maxTravelPx = 0;
  }

  /** Returns `true` when camera orientation changed and a render should be scheduled. */
  onPointerMove(x: number, y: number): boolean {
    if (!this.pointerActive) return false;
    const dx = x - this.lastX;
    const dy = y - this.lastY;
    this.lastX = x;
    this.lastY = y;
    this.maxTravelPx = Math.max(
      this.maxTravelPx,
      Math.hypot(x - this.pointerStartX, y - this.pointerStartY),
    );
    if (!this.enableRotate || (dx === 0 && dy === 0)) return false;
    this.desiredAzimuth -= dx * this.rotateSpeed;
    this.desiredPolar = clamp(
      this.desiredPolar - dy * this.rotateSpeed,
      this.minPolar,
      this.maxPolar,
    );
    return true;
  }

  onPointerUp(
    x: number,
    y: number,
    rectWidth: number,
    rectHeight: number,
  ): OrbitPointerReleaseResult {
    const travel = Math.max(
      this.maxTravelPx,
      Math.hypot(x - this.pointerStartX, y - this.pointerStartY),
    );
    const wasActive = this.pointerActive;
    this.pointerActive = false;
    const u = rectWidth > 0 ? clamp(x / rectWidth, 0, 1) : 0.5;
    const v = rectHeight > 0 ? clamp(y / rectHeight, 0, 1) : 0.5;
    return {
      wasDragging: wasActive && travel >= this.tapThresholdPx,
      isTap: wasActive && travel < this.tapThresholdPx,
      u,
      v,
      ndcX: u * 2 - 1,
      ndcY: -(v * 2 - 1),
    };
  }

  onPointerCancel(): void {
    this.pointerActive = false;
  }

  /** Applies mouse wheel or two-finger pinch delta; returns `true` when zoom changed. */
  onWheel(deltaY: number, deltaMode = 0): boolean {
    if (!this.enableZoom || !Number.isFinite(deltaY) || deltaY === 0) return false;
    const normalized = deltaMode === 1 ? deltaY * 24 : deltaY;
    const scale = Math.exp(normalized * this.zoomSpeed);
    const next = clamp(this.desiredRadius * scale, this.minRadius, this.maxRadius);
    if (Math.abs(next - this.desiredRadius) < 1e-4) return false;
    this.desiredRadius = next;
    return true;
  }

  applyToCamera(camera: THREE.PerspectiveCamera): void {
    const sinPhi = Math.sin(this.polar);
    camera.position.set(
      this.target.x + this.radius * sinPhi * Math.sin(this.azimuth),
      this.target.y + this.radius * Math.cos(this.polar),
      this.target.z + this.radius * sinPhi * Math.cos(this.azimuth),
    );
    camera.lookAt(this.target);
  }

  /**
   * Advances damping toward target spherical coordinates and updates `camera`.
   * Returns `true` if still moving (caller should request another demand frame).
   */
  update(camera: THREE.PerspectiveCamera, deltaSec: number): boolean {
    const alpha = 1 - Math.exp(-this.damping * Math.max(0.001, Math.min(0.1, deltaSec)));
    this.azimuth += (this.desiredAzimuth - this.azimuth) * alpha;
    this.polar += (this.desiredPolar - this.polar) * alpha;
    this.radius += (this.desiredRadius - this.radius) * alpha;
    this.target.lerp(this.desiredTarget, alpha);

    const settled =
      Math.abs(this.desiredAzimuth - this.azimuth) < 1e-4 &&
      Math.abs(this.desiredPolar - this.polar) < 1e-4 &&
      Math.abs(this.desiredRadius - this.radius) < 1e-4 &&
      this.target.distanceToSquared(this.desiredTarget) < 1e-6;

    if (settled) {
      this.azimuth = this.desiredAzimuth;
      this.polar = this.desiredPolar;
      this.radius = this.desiredRadius;
      this.target.copy(this.desiredTarget);
    }

    this.applyToCamera(camera);
    return !settled;
  }
}
