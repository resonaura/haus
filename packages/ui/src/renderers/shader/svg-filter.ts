/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

const SVG_NS = 'http://www.w3.org/2000/svg';
const DISP_CENTER_BIAS_MATRIX = '1 0 0 0 -0.0019607843 0 1 0 0 -0.0019607843 0 0 1 0 0 0 0 0 1 0';
const CHANNEL_R_MATRIX = '1 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 1 0';
const CHANNEL_G_MATRIX = '0 0 0 0 0 0 1 0 0 0 0 0 0 0 0 0 0 0 1 0';
const CHANNEL_B_MATRIX = '0 0 0 0 0 0 0 0 0 0 0 0 1 0 0 0 0 0 1 0';

export interface UniformOverlaySpec {
  readonly rgb: string;
  readonly opacity: number;
}

export interface CompiledSvgBackdropFilter {
  readonly key: string;
  readonly width: number;
  readonly height: number;
  readonly scale: number;
  readonly dispGUrl?: string;
  readonly dispRUrl?: string;
  readonly dispBUrl?: string;
  readonly colorMatrix?: string;
  readonly uniformOverlay?: UniformOverlaySpec;
  readonly overlayUrl?: string;
  readonly additiveUrl?: string;
}

export interface SvgPrimitiveDescriptor {
  readonly tag:
    'feImage' | 'feColorMatrix' | 'feDisplacementMap' | 'feBlend' | 'feFlood' | 'feComposite';
  readonly attrs: Readonly<Record<string, string>>;
}

/** Builds the declarative SVG `<filter>` primitive chain for a compiled backdrop shader. */
export function buildSvgFilterPrimitives(
  spec: CompiledSvgBackdropFilter,
): readonly SvgPrimitiveDescriptor[] {
  const W = String(spec.width);
  const H = String(spec.height);
  const nodes: SvgPrimitiveDescriptor[] = [];
  let current = 'SourceGraphic';

  if (spec.dispGUrl && spec.scale > 0) {
    const scaleStr = String(spec.scale);
    if (spec.dispRUrl && spec.dispBUrl) {
      const channels: ReadonlyArray<readonly [string, string, string]> = [
        ['R', spec.dispRUrl, CHANNEL_R_MATRIX],
        ['G', spec.dispGUrl, CHANNEL_G_MATRIX],
        ['B', spec.dispBUrl, CHANNEL_B_MATRIX],
      ];
      for (const [ch, href, matrix] of channels) {
        nodes.push(
          {
            tag: 'feImage',
            attrs: {
              href,
              x: '0',
              y: '0',
              width: W,
              height: H,
              preserveAspectRatio: 'none',
              result: `raw${ch}`,
            },
          },
          {
            tag: 'feColorMatrix',
            attrs: {
              in: `raw${ch}`,
              type: 'matrix',
              values: DISP_CENTER_BIAS_MATRIX,
              result: `map${ch}`,
            },
          },
          {
            tag: 'feDisplacementMap',
            attrs: {
              in: 'SourceGraphic',
              in2: `map${ch}`,
              scale: scaleStr,
              xChannelSelector: 'R',
              yChannelSelector: 'G',
              result: `d${ch}`,
            },
          },
          {
            tag: 'feColorMatrix',
            attrs: { in: `d${ch}`, type: 'matrix', values: matrix, result: `c${ch}` },
          },
        );
      }
      nodes.push(
        { tag: 'feBlend', attrs: { in: 'cR', in2: 'cG', mode: 'screen', result: 'rg' } },
        { tag: 'feBlend', attrs: { in: 'rg', in2: 'cB', mode: 'screen', result: 'dispOut' } },
      );
    } else {
      nodes.push(
        {
          tag: 'feImage',
          attrs: {
            href: spec.dispGUrl,
            x: '0',
            y: '0',
            width: W,
            height: H,
            preserveAspectRatio: 'none',
            result: 'rawG',
          },
        },
        {
          tag: 'feColorMatrix',
          attrs: {
            in: 'rawG',
            type: 'matrix',
            values: DISP_CENTER_BIAS_MATRIX,
            result: 'mapG',
          },
        },
        {
          tag: 'feDisplacementMap',
          attrs: {
            in: 'SourceGraphic',
            in2: 'mapG',
            scale: scaleStr,
            xChannelSelector: 'R',
            yChannelSelector: 'G',
            result: 'dispOut',
          },
        },
      );
    }
    current = 'dispOut';
  }

  if (spec.colorMatrix) {
    nodes.push({
      tag: 'feColorMatrix',
      attrs: { in: current, type: 'matrix', values: spec.colorMatrix, result: 'matOut' },
    });
    current = 'matOut';
  }

  if (spec.overlayUrl) {
    nodes.push(
      {
        tag: 'feImage',
        attrs: {
          href: spec.overlayUrl,
          x: '0',
          y: '0',
          width: W,
          height: H,
          preserveAspectRatio: 'none',
          result: 'ovImg',
        },
      },
      {
        tag: 'feComposite',
        attrs: { in: 'ovImg', in2: current, operator: 'over', result: 'ovOut' },
      },
    );
    current = 'ovOut';
  } else if (spec.uniformOverlay) {
    nodes.push(
      {
        tag: 'feFlood',
        attrs: {
          'flood-color': spec.uniformOverlay.rgb,
          'flood-opacity': String(spec.uniformOverlay.opacity),
          x: '0',
          y: '0',
          width: W,
          height: H,
          result: 'ovFlood',
        },
      },
      {
        tag: 'feComposite',
        attrs: { in: 'ovFlood', in2: current, operator: 'over', result: 'ovOut' },
      },
    );
    current = 'ovOut';
  }

  if (spec.additiveUrl) {
    nodes.push(
      {
        tag: 'feImage',
        attrs: {
          href: spec.additiveUrl,
          x: '0',
          y: '0',
          width: W,
          height: H,
          preserveAspectRatio: 'none',
          result: 'addImg',
        },
      },
      {
        tag: 'feComposite',
        attrs: {
          in: current,
          in2: 'addImg',
          operator: 'arithmetic',
          k1: '0',
          k2: '1',
          k3: '1',
          k4: '0',
          result: 'addOut',
        },
      },
    );
  }

  return nodes;
}

/** Populates a live SVG `<filter>` DOM node from a compiled backdrop shader spec. */
export function populateSvgFilterElement(
  doc: Document,
  filterEl: SVGFilterElement,
  filterId: string,
  spec: CompiledSvgBackdropFilter,
): void {
  filterEl.setAttribute('id', filterId);
  filterEl.setAttribute('filterUnits', 'userSpaceOnUse');
  filterEl.setAttribute('primitiveUnits', 'userSpaceOnUse');
  filterEl.setAttribute('x', '0');
  filterEl.setAttribute('y', '0');
  filterEl.setAttribute('width', String(spec.width));
  filterEl.setAttribute('height', String(spec.height));
  filterEl.setAttribute('color-interpolation-filters', 'sRGB');
  filterEl.replaceChildren();

  for (const prim of buildSvgFilterPrimitives(spec)) {
    const el = doc.createElementNS(SVG_NS, prim.tag);
    for (const [k, v] of Object.entries(prim.attrs)) {
      el.setAttribute(k, v);
    }
    filterEl.appendChild(el);
  }
}
