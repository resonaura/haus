/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

export interface Spring {
  paint(): void;
  /** Heads for `target`: at once if `instant`, and thrown at `velocity` (units/s) when released. */
  set(target: number, instant?: boolean, velocity?: number): void;
  tune(stiffness: number, damping: number): void;
  readonly value: number;
  readonly target: number;
  stop(): void;
}

interface SpringState {
  value: number;
  target: number;
  velocity: number;
  stiffness: number;
  damping: number;
  reducedMotion: () => boolean;
  paint: (value: number) => void;
}

const moving = new Set<SpringState>();
const pendingFlush = new Set<() => void>();
let ticking = false;
let stirred = -Infinity;
let frameId = 0;
let usingTimeout = false;
let lastTime = 0;

/**
 * Coalesces a compositor update so multiple coupled springs (`x`, `width`, `lift`)
 * advancing in the same frame flush to the host once instead of N times.
 */
export function scheduleAfterSpringTick(fn: () => void): void {
  if (ticking) {
    pendingFlush.add(fn);
  } else {
    fn();
  }
}

function nowPerf(): number {
  if (typeof document !== 'undefined' && typeof document.timeline?.currentTime === 'number') {
    return document.timeline.currentTime;
  }
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

function isDocumentHidden(): boolean {
  return typeof document !== 'undefined' && Boolean(document.hidden);
}

export function prefersReducedMotion(): boolean {
  if (typeof globalThis.matchMedia !== 'function') return false;
  return globalThis.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** Whether `since` (ms by `Date.now()`) was less than `span` ms ago. */
export function within(since: number, span: number): boolean {
  const ago = Date.now() - since;
  return ago >= 0 && ago < span;
}

/** Whether any spring is currently in flight. */
export const springing = (): boolean => moving.size > 0 && within(stirred, 250);

function scheduleFrame(cb: (time: number) => void): void {
  if (typeof globalThis.requestAnimationFrame === 'function') {
    usingTimeout = false;
    frameId = globalThis.requestAnimationFrame(cb);
  } else {
    usingTimeout = true;
    frameId = Number(setTimeout(() => cb(nowPerf()), 8));
  }
}

function cancelScheduledFrame(): void {
  if (!frameId) return;
  if (usingTimeout) {
    clearTimeout(frameId);
  } else if (typeof globalThis.cancelAnimationFrame === 'function') {
    globalThis.cancelAnimationFrame(frameId);
  }
  frameId = 0;
}

function advance(s: SpringState, dt: number): void {
  const x = s.value - s.target;
  const v = s.velocity;
  const half = s.damping / 2;
  const discriminant = half * half - s.stiffness;

  if (Math.abs(discriminant) < 1e-4) {
    const decay = Math.exp(-half * dt);
    const b = v + half * x;
    s.value = s.target + decay * (x + b * dt);
    s.velocity = decay * (v - half * b * dt);
  } else if (discriminant > 0) {
    const root = Math.sqrt(discriminant);
    const r1 = -half + root;
    const r2 = -half - root;
    const a = (v - r2 * x) / (r1 - r2);
    const b = x - a;
    s.value = s.target + a * Math.exp(r1 * dt) + b * Math.exp(r2 * dt);
    s.velocity = a * r1 * Math.exp(r1 * dt) + b * r2 * Math.exp(r2 * dt);
  } else {
    const omega = Math.sqrt(-discriminant);
    const decay = Math.exp(-half * dt);
    const cos = Math.cos(omega * dt);
    const sin = Math.sin(omega * dt);
    s.value = s.target + decay * (x * cos + ((v + half * x) / omega) * sin);
    s.velocity = decay * (v * cos - ((half * v + s.stiffness * x) / omega) * sin);
  }
}

function tick(time: number): void {
  frameId = 0;
  stirred = Date.now();
  const dt = Math.min(0.1, Math.max(0.001, (time - lastTime) / 1000));
  lastTime = time;
  const activeSprings = Array.from(moving);
  ticking = true;
  try {
    for (const s of activeSprings) {
      advance(s, dt);
      if (Math.abs(s.value - s.target) < 1e-4 && Math.abs(s.velocity) < 1e-3) {
        s.value = s.target;
        s.velocity = 0;
        moving.delete(s);
      }
      s.paint(s.value);
    }
    if (pendingFlush.size > 0) {
      const callbacks = Array.from(pendingFlush);
      pendingFlush.clear();
      for (const fn of callbacks) fn();
    }
  } finally {
    ticking = false;
  }
  if (moving.size > 0) scheduleFrame(tick);
}

export function createSpring(
  initial: number,
  stiffness: number,
  damping: number,
  paint: (value: number) => void,
  reducedMotion: () => boolean = prefersReducedMotion,
): Spring {
  const s: SpringState = {
    value: initial,
    target: initial,
    velocity: 0,
    stiffness,
    damping,
    reducedMotion,
    paint,
  };
  return {
    get value() {
      return s.value;
    },
    get target() {
      return s.target;
    },
    paint: () => paint(s.value),
    set(target, instant = false, velocity) {
      s.target = target;
      if (velocity !== undefined) s.velocity = velocity;
      if (instant || isDocumentHidden() || s.reducedMotion()) {
        const changed = s.value !== target;
        s.value = target;
        s.velocity = 0;
        moving.delete(s);
        if (moving.size === 0) cancelScheduledFrame();
        if (changed || instant) paint(target);
        return;
      }
      if (Math.abs(s.value - target) < 1e-5 && Math.abs(s.velocity) < 1e-4) {
        if (s.value !== target) {
          s.value = target;
          paint(target);
        }
        return;
      }
      moving.add(s);
      stirred = Date.now();
      if (!frameId) {
        lastTime = nowPerf();
        scheduleFrame(tick);
      }
    },
    tune(nextStiffness, nextDamping) {
      s.stiffness = nextStiffness;
      s.damping = nextDamping;
    },
    stop: () => {
      moving.delete(s);
      if (moving.size === 0) cancelScheduledFrame();
    },
  };
}
