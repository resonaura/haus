/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import type { RadialGradientGeometry } from './materials.js';

/** Alpha-only gradient stop: `alpha` 1 keeps content visible, 0 hides it. */
export interface MaskStop {
  readonly offset: number;
  readonly alpha: number;
}

export interface LinearMaskIR {
  readonly kind: 'linear';
  readonly angleDeg: number;
  readonly stops: readonly MaskStop[];
}

export interface RadialMaskIR {
  readonly kind: 'radial';
  readonly stops: readonly MaskStop[];
  readonly radial?: RadialGradientGeometry;
}

/** Fixed-size (px) fades from each edge inward. */
export interface EdgeMaskIR {
  readonly kind: 'edges';
  readonly top?: number;
  readonly right?: number;
  readonly bottom?: number;
  readonly left?: number;
}

export type MaskIR = LinearMaskIR | RadialMaskIR | EdgeMaskIR;

export interface SurfaceMask {
  readonly kind: MaskIR['kind'];
  toIR(): MaskIR;
}

export class LinearMask implements SurfaceMask {
  readonly kind = 'linear' as const;
  constructor(
    readonly stops: readonly MaskStop[],
    readonly angleDeg = 180,
  ) {}

  toIR(): LinearMaskIR {
    return { kind: 'linear', angleDeg: this.angleDeg, stops: this.stops };
  }
}

export class RadialMask implements SurfaceMask {
  readonly kind = 'radial' as const;
  constructor(
    readonly stops: readonly MaskStop[],
    readonly radial?: RadialGradientGeometry,
  ) {}

  toIR(): RadialMaskIR {
    return { kind: 'radial', stops: this.stops, ...(this.radial ? { radial: this.radial } : {}) };
  }
}

export class EdgeMask implements SurfaceMask {
  readonly kind = 'edges' as const;
  constructor(
    readonly edges: {
      readonly top?: number;
      readonly right?: number;
      readonly bottom?: number;
      readonly left?: number;
    },
  ) {}

  toIR(): EdgeMaskIR {
    return { kind: 'edges', ...this.edges };
  }
}

export function normalizeMaskIR(mask?: SurfaceMask | MaskIR): MaskIR | undefined {
  if (!mask) return undefined;
  return 'toIR' in mask && typeof mask.toIR === 'function' ? mask.toIR() : (mask as MaskIR);
}

export interface MaskCss {
  readonly image: string;
  readonly composite?: 'intersect';
}

function clampAlpha(value: number): number {
  return Number(Math.max(0, Math.min(1, value)).toFixed(3));
}

/**
 * Stop positions are expressed through `--haus-mask-from` / `--haus-mask-to` (registered
 * `<percentage>` properties), so motion can wipe or reveal a mask by animating them.
 */
function stopCss(stops: readonly MaskStop[]): string {
  return stops
    .map(
      (stop) =>
        `rgba(0, 0, 0, ${clampAlpha(stop.alpha)}) calc(var(--haus-mask-from, 0%) + (var(--haus-mask-to, 100%) - var(--haus-mask-from, 0%)) * ${Number(stop.offset.toFixed(4))})`,
    )
    .join(', ');
}

/** Compiles a mask IR to CSS `mask-image` layers shared by DOM/Electron renderers. */
export function maskToCss(mask: MaskIR): MaskCss | undefined {
  switch (mask.kind) {
    case 'linear':
      if (mask.stops.length < 2) return undefined;
      return { image: `linear-gradient(${mask.angleDeg}deg, ${stopCss(mask.stops)})` };
    case 'radial': {
      if (mask.stops.length < 2) return undefined;
      const shape = mask.radial?.shape ?? 'ellipse';
      const cx = Math.round((mask.radial?.centerX ?? 0.5) * 100);
      const cy = Math.round((mask.radial?.centerY ?? 0.5) * 100);
      return { image: `radial-gradient(${shape} at ${cx}% ${cy}%, ${stopCss(mask.stops)})` };
    }
    case 'edges': {
      const layers: string[] = [];
      const edge = (direction: string, side: string, size: number | undefined) => {
        if (size && size > 0) {
          // The registered strength property lets motion fade each edge in or out.
          layers.push(
            `linear-gradient(${direction}, transparent 0, #000 calc(${size}px * var(--haus-mask-${side}, 1)))`,
          );
        }
      };
      edge('to bottom', 'top', mask.top);
      edge('to left', 'right', mask.right);
      edge('to top', 'bottom', mask.bottom);
      edge('to right', 'left', mask.left);
      if (!layers.length) return undefined;
      return { image: layers.join(', '), ...(layers.length > 1 ? { composite: 'intersect' } : {}) };
    }
  }
}
