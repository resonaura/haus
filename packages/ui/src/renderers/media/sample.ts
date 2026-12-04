/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { HostPixelSample } from '../host-media.js';

/** An opt-in 64px CPU tile; never reads the screen or retains a full video frame. */
export function createDomPixelSampler() {
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d', { willReadFrequently: true });
  return (source: HTMLImageElement | HTMLVideoElement): HostPixelSample | null => {
    const sourceWidth = 'videoWidth' in source ? source.videoWidth : source.naturalWidth;
    const sourceHeight = 'videoHeight' in source ? source.videoHeight : source.naturalHeight;
    if (!context || sourceWidth <= 0 || sourceHeight <= 0) return null;
    const scale = Math.min(1, 64 / Math.max(sourceWidth, sourceHeight));
    canvas.width = Math.max(1, Math.round(sourceWidth * scale));
    canvas.height = Math.max(1, Math.round(sourceHeight * scale));
    try {
      context.drawImage(source, 0, 0, canvas.width, canvas.height);
      const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
      return {
        width: canvas.width,
        height: canvas.height,
        sourceWidth,
        sourceHeight,
        pixels: new Uint8Array(pixels.buffer, pixels.byteOffset, pixels.byteLength),
        format: 'rgba',
      };
    } catch {
      // A tainted/cross-origin canvas is unknown, never evidence for a colour change.
      return null;
    }
  };
}
