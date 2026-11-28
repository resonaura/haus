/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/** Visual geometry shared by TSX controls and scene blueprints. */
export const SWITCH_SIZES = {
  sm: { width: 32, height: 18, thumbWidth: 15, thumbHeight: 12, pad: 3 },
  md: { width: 38, height: 20, thumbWidth: 18, thumbHeight: 14, pad: 3 },
  lg: { width: 46, height: 24, thumbWidth: 22, thumbHeight: 18, pad: 3 },
} as const;

const sliderSize = (size: (typeof SWITCH_SIZES)[keyof typeof SWITCH_SIZES]) => ({
  trackHeight: size.height,
  thumbWidth: size.thumbWidth,
  thumbHeight: size.thumbHeight,
  pad: size.pad,
  minFill: size.thumbWidth + size.pad * 2,
});

export const SLIDER_SIZES = {
  sm: sliderSize(SWITCH_SIZES.sm),
  md: sliderSize(SWITCH_SIZES.md),
  lg: sliderSize(SWITCH_SIZES.lg),
} as const;
