/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { UiMotionSpec } from '../../ir/motion.js';

const APPLE_DECEL: readonly [number, number, number, number] = [0.22, 1, 0.36, 1];

export const ONBOARDING_STATIC_MOTION: UiMotionSpec = {
  initial: false,
  animate: { opacity: 1, x: 0, y: 0 },
  durationMs: 1,
};

export const ONBOARDING_GLOW_MOTION: UiMotionSpec = {
  initial: { opacity: 0 },
  animate: { opacity: 1 },
  durationMs: 420,
  ease: APPLE_DECEL,
};

export const ONBOARDING_TOPBAR_MOTION: UiMotionSpec = {
  initial: { opacity: 0, y: -6 },
  animate: { opacity: 1, y: 0 },
  durationMs: 280,
  ease: APPLE_DECEL,
};

export const ONBOARDING_CARD_MOTION: UiMotionSpec = {
  initial: { opacity: 0, y: 16, scale: 0.978 },
  animate: { opacity: 1, y: 0, scale: 1 },
  durationMs: 360,
  ease: APPLE_DECEL,
};

export const ONBOARDING_FOOTER_MOTION: UiMotionSpec = {
  initial: { opacity: 0, y: 6 },
  animate: { opacity: 1, y: 0 },
  delayMs: 80,
  durationMs: 280,
  ease: APPLE_DECEL,
};

export const ONBOARDING_CONTENT_MOTION: UiMotionSpec = {
  initial: { opacity: 0, y: 8, scale: 0.992 },
  animate: { opacity: 1, y: 0, scale: 1 },
  durationMs: 260,
  ease: APPLE_DECEL,
};

export const ONBOARDING_STEP_FORWARD_MOTION: UiMotionSpec = {
  initial: { opacity: 0, x: 14 },
  animate: { opacity: 1, x: 0 },
  durationMs: 260,
  ease: APPLE_DECEL,
};

export const ONBOARDING_STEP_BACK_MOTION: UiMotionSpec = {
  initial: { opacity: 0, x: -10 },
  animate: { opacity: 1, x: 0 },
  durationMs: 240,
  ease: APPLE_DECEL,
};

export const ONBOARDING_TAB_MOTION: UiMotionSpec = {
  initial: { opacity: 0, y: 6 },
  animate: { opacity: 1, y: 0 },
  durationMs: 220,
  ease: APPLE_DECEL,
};

export const ONBOARDING_ALERT_MOTION: UiMotionSpec = {
  initial: { opacity: 0, y: -4, scale: 0.99 },
  animate: { opacity: 1, y: 0, scale: 1 },
  durationMs: 200,
  ease: APPLE_DECEL,
};

export function onboardingListItemMotion(index: number): UiMotionSpec {
  return {
    initial: { opacity: 0, y: 8 },
    animate: { opacity: 1, y: 0 },
    delayMs: Math.min(index, 5) * 35,
    durationMs: 240,
    ease: APPLE_DECEL,
  };
}

/** Smooth arrival motion when entering a Home workspace from onboarding, demo, or switch-home. */
export const HOME_SIDEBAR_ENTRANCE_MOTION: UiMotionSpec = {
  initial: { opacity: 0, x: -10 },
  animate: { opacity: 1, x: 0 },
  durationMs: 320,
  ease: APPLE_DECEL,
};

export const HOME_WORKSPACE_ENTRANCE_MOTION: UiMotionSpec = {
  initial: { opacity: 0, y: 12, scale: 0.992 },
  animate: { opacity: 1, y: 0, scale: 1 },
  delayMs: 25,
  durationMs: 360,
  ease: APPLE_DECEL,
};
