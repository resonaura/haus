/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  Glass,
  HausUiProvider,
  LiquidGlassMaterial,
  ShaderMaterial,
  Text,
  buildProbeFragmentShaderGlsl,
  buildSvgFilterPrimitives,
  colorToken,
  compileStyleToReactCss,
  corners,
  createDefaultShaderRegistry,
  createHausUiTheme,
  rgba,
  transpileGpuiWgslToGlsl,
  type RenderContext,
  type ShaderPassDescriptor,
} from '../../src/index.js';
import { HomeCategoryDock } from '../../src/components/index.js';
import { styleFor } from '../../src/gpui/style.js';
import { mergeMotionLayerIntoStyle } from '../../src/renderers/motion/imperative.js';
import { createLensMaterial } from '../../src/tokens/controls.js';

function createContext(overrides: Partial<RenderContext['viewport']> = {}): RenderContext {
  return {
    theme: createHausUiTheme('dark'),
    viewport: {
      width: 1280,
      height: 800,
      dpr: 2,
      reducedMotion: false,
      reducedTransparency: false,
      highContrast: false,
      ...overrides,
    },
    shaderRegistry: createDefaultShaderRegistry(),
  };
}

function stripWgslComments(source: string): string {
  return source
    .replace(/\/\/[^\n]*/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

describe('Unified WGSL -> SVG backdrop shader pipeline', () => {
  it('shares the exact canonical liquid-glass.wgsl algorithm with GPUIX native compositor', () => {
    const uiWgsl = readFileSync(resolve('packages/ui/src/shaders/liquid-glass.wgsl'), 'utf8');
    const gpuiWgsl = readFileSync(
      resolve('packages/gpui/vendor/gpuix/packages/native/src/shaders/liquid-glass.wgsl'),
      'utf8',
    );
    expect(stripWgslComments(uiWgsl)).toBe(stripWgslComments(gpuiWgsl));
  });

  it('transpiles canonical WGSL shaders (liquid-glass, glass-rim, progressive-blur, custom) to valid GLSL ES 3.00', () => {
    const liquidWgsl = readFileSync(resolve('packages/ui/src/shaders/liquid-glass.wgsl'), 'utf8');
    const rimWgsl = readFileSync(resolve('packages/ui/src/shaders/glass-rim.wgsl'), 'utf8');
    const blurWgsl = readFileSync(resolve('packages/ui/src/shaders/progressive-blur.wgsl'), 'utf8');

    const liquidGlsl = transpileGpuiWgslToGlsl(liquidWgsl);
    expect(liquidGlsl).toContain('vec4 shade(ShaderInput wgsl_input)');
    expect(liquidGlsl).toContain('haus_bevel_disp');
    expect(liquidGlsl).toContain('sample_backdrop(');
    expect(liquidGlsl).toContain('vec2[8](');
    expect(liquidGlsl).not.toContain('->');

    const rimGlsl = transpileGpuiWgslToGlsl(rimWgsl);
    expect(rimGlsl).toContain('vec4 shade(ShaderInput wgsl_input)');
    expect(rimGlsl).toContain('else if');

    const blurGlsl = transpileGpuiWgslToGlsl(blurWgsl);
    expect(blurGlsl).toContain('vec4 shade(ShaderInput wgsl_input)');
    expect(blurGlsl).toContain('sample_backdrop(wgsl_input.uv)');

    const probeSource = buildProbeFragmentShaderGlsl(liquidGlsl);
    expect(probeSource).toContain('#version 300 es');
    expect(probeSource).toContain('gpui_eval_disp');
  });

  it('aligns GPUIX and DOM uniform packing, magnification lens behavior, and opaque token tintOpacity', () => {
    const ctx = createContext();
    const switchLens = createLensMaterial(ctx.theme, {
      refractionStrength: 0,
      chromaticDispersion: 1.1,
      magnification: 0.86,
      blurRadius: 0,
      tintOpacity: 0.04,
    });
    const cornerSpec = corners(999, 'round');
    const gpuiStyle = styleFor({ material: switchLens, corners: cornerSpec }, ctx);
    const domStyle = compileStyleToReactCss({ material: switchLens, corners: cornerSpec }, ctx);

    expect(domStyle.shaderBackdrop).toBeDefined();
    expect(gpuiStyle.liquidGlass?.refractionStrength).toBe(
      domStyle.shaderBackdrop?.liquidGlass?.refractionStrength,
    );
    expect(gpuiStyle.liquidGlass?.dispersion).toBe(
      domStyle.shaderBackdrop?.liquidGlass?.dispersion,
    );
    expect(gpuiStyle.liquidGlass?.magnification).toBeCloseTo(0.86, 4);
    expect(domStyle.shaderBackdrop?.liquidGlass?.magnification).toBeCloseTo(0.86, 4);
    expect(domStyle.shaderBackdrop?.blurRadius).toBe(0);
    expect(domStyle.shaderBackdrop?.samplesBackdrop).toBe(true);

    // Opaque theme token (`surface`) with explicit tintOpacity must NOT become alpha=1 in DOM fallback
    const dialogGlass = new LiquidGlassMaterial({
      blurRadius: 24,
      tintColor: colorToken('surface'),
      tintOpacity: 0.84,
      refractionStrength: 16,
      ior: 1.62,
      specularDial: 1.1,
    });
    const dialogDom = compileStyleToReactCss(
      { material: dialogGlass, corners: corners(26, 'superellipse', 1.4) },
      ctx,
    );
    expect(dialogDom.style.backgroundColor).toContain('0.84)');
    expect(dialogDom.shaderBackdrop?.params[2]).toBeCloseTo(1.62, 4);
    expect(dialogDom.shaderBackdrop?.params[6]).toBeCloseTo(1.1, 4);
    expect(dialogDom.shaderBackdrop?.params[10]).toBeCloseTo(0.84, 4);
  });

  it('packs custom WGSL backdrop shaders identically for GPUIX and Web/Electron SVG filters', () => {
    const ctx = createContext();
    const customPass: ShaderPassDescriptor = {
      id: 'haus.test-ripple.v1',
      stage: 'backdrop',
      samplesBackdrop: true,
      uniforms: {
        amplitude: { type: 'f32', value: 12 },
        center: { type: 'vec2', value: [0.5, 0.5] },
        tint: { type: 'color', value: rgba(56, 189, 248, 0.25) },
      },
      targets: {
        wgsl: `
          fn shade(input: ShaderInput) -> vec4<f32> {
            let d = input.uv - input.params[0].yz;
            let shift = d * (input.params[0].x / max(input.size.x, 1.0));
            let bg = sample_backdrop(clamp(input.uv + shift, vec2<f32>(0.0), vec2<f32>(1.0)));
            return vec4<f32>(mix(bg.rgb, input.colors[0].rgb, input.colors[0].a), 1.0);
          }
        `,
      },
    };
    const mat = new ShaderMaterial([customPass], {
      backdrop: { blurRadius: 8, saturation: 1.2 },
    });

    const gpuiStyle = styleFor({ material: mat }, ctx);
    const domStyle = compileStyleToReactCss({ material: mat }, ctx);

    expect(gpuiStyle.shader?.params[0]).toBe(12);
    expect(gpuiStyle.shader?.params[1]).toBe(0.5);
    expect(gpuiStyle.shader?.params[2]).toBe(0.5);
    expect(domStyle.shaderBackdrop?.params.slice(0, 3)).toEqual([12, 0.5, 0.5]);
    expect(domStyle.shaderBackdrop?.colors[0]?.[0]).toBeCloseTo(56 / 255, 3);
    expect(domStyle.shaderBackdrop?.colors[0]?.[3]).toBeCloseTo(0.25, 3);
    expect(domStyle.shaderBackdrop?.blurRadius).toBe(8);
  });

  it('builds valid SVG filter primitive chains with chroma split, saturation matrix, overlay, and additive rim', () => {
    const primitives = buildSvgFilterPrimitives({
      key: 'test',
      width: 240,
      height: 120,
      scale: 24,
      dispGUrl: 'data:image/png;base64,g',
      dispRUrl: 'data:image/png;base64,r',
      dispBUrl: 'data:image/png;base64,b',
      colorMatrix: '1.2 0 0 0 0 0 1.2 0 0 0 0 0 1.2 0 0 0 0 0 1 0',
      overlayUrl: 'data:image/png;base64,ov',
      additiveUrl: 'data:image/png;base64,add',
    });

    const feImages = primitives.filter((p) => p.tag === 'feImage');
    const feDisps = primitives.filter((p) => p.tag === 'feDisplacementMap');
    const feBlends = primitives.filter((p) => p.tag === 'feBlend');
    const feComposites = primitives.filter((p) => p.tag === 'feComposite');

    expect(feImages).toHaveLength(5);
    expect(feDisps).toHaveLength(3);
    expect(feBlends.every((b) => b.attrs.mode === 'screen')).toBe(true);
    expect(feComposites.map((c) => c.attrs.operator)).toEqual(['over', 'arithmetic']);
    for (const img of feImages) {
      expect(img.attrs.width).toBe('240');
      expect(img.attrs.height).toBe('120');
      expect(img.attrs.preserveAspectRatio).toBe('none');
    }
  });

  it('zeroes base layout inset axes when imperative motionLayer supplies left/top to avoid double offsets', () => {
    const merged = mergeMotionLayerIntoStyle(
      {
        layout: {
          position: 'absolute',
          inset: { top: { unit: 'px', value: 8 }, left: { unit: 'px', value: 74 } },
        },
      },
      { left: 74, top: 8, width: 36, height: 24 },
    );
    expect(merged?.layout?.inset?.left).toEqual({ unit: 'px', value: 0 });
    expect(merged?.layout?.inset?.top).toEqual({ unit: 'px', value: 0 });
    expect(merged?.transform?.translateX).toBe(74);
    expect(merged?.transform?.translateY).toBe(8);
  });

  it('isolates container LiquidGlass backdrop on a sibling layer behind foreground content and lenses', () => {
    const glassMarkup = renderToStaticMarkup(
      React.createElement(
        HausUiProvider,
        { mode: 'dark' },
        React.createElement(
          Glass,
          { id: 'test-glass-card' },
          React.createElement(Text, null, 'Inner content'),
        ),
      ),
    );
    expect(glassMarkup).not.toMatch(/id="test-glass-card"[^>]*data-haus-shader=/);
    expect(glassMarkup).toMatch(/aria-hidden="true"[^>]*data-haus-shader="haus\.liquid-glass\.v1"/);

    const dockMarkup = renderToStaticMarkup(
      React.createElement(
        HausUiProvider,
        { mode: 'dark' },
        React.createElement(HomeCategoryDock, {
          categories: [{ id: 'lights', name: 'Lights', summary: '4' }],
          selected: null,
          onSelect: () => {},
          liquidGlass: { enabled: true },
        }),
      ),
    );
    expect(dockMarkup).not.toMatch(/id="home-category-dock"[^>]*data-haus-shader=/);
    expect(dockMarkup).toMatch(/aria-hidden="true"[^>]*data-haus-shader="haus\.liquid-glass\.v1"/);
  });
});
