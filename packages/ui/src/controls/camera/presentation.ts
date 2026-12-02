/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

export interface MediaSize {
  readonly width: number;
  readonly height: number;
}

export function playbackVolume(value: number | undefined): number {
  return value === undefined || !Number.isFinite(value) ? 1 : Math.max(0, Math.min(1, value));
}
export interface MediaCompositionOptions {
  readonly fitTransitionMs?: number;
  readonly handoffDurationMs?: number;
  readonly loading?: boolean;
}

/** One geometry policy: centre a complete frame, then scale it uniformly to cover. */
export function mediaFrameLayout(container: MediaSize, source?: MediaSize) {
  const valid = (size: MediaSize) =>
    Number.isFinite(size.width) &&
    Number.isFinite(size.height) &&
    size.width > 0 &&
    size.height > 0;
  if (!valid(container) || !source || !valid(source)) return undefined;
  const fit = Math.min(container.width / source.width, container.height / source.height);
  const width = source.width * fit,
    height = source.height * fit;
  return {
    width,
    height,
    x: (container.width - width) / 2,
    y: (container.height - height) / 2,
    coverScale: Math.max(container.width / width, container.height / height),
    horizontalBars: width < container.width - 0.5,
    inset: Math.max(
      (container.width - width) / (2 * container.width),
      (container.height - height) / (2 * container.height),
    ),
  };
}
