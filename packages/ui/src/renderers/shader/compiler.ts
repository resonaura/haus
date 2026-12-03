/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { PROBE_VERTEX_SHADER_GLSL, buildProbeFragmentShaderGlsl } from './probe-glsl.js';
import type { CompiledSvgBackdropFilter, UniformOverlaySpec } from './svg-filter.js';
import type { ResolvedShaderBackdrop } from './uniforms.js';
import { transpileGpuiWgslToGlsl } from './wgsl-to-glsl.js';

const MAX_CACHE_ENTRIES = 96;
const MAX_DISP_TEX_DIM = 320;
const MAX_OVERLAY_TEX_DIM = 512;

interface ProbeUniformLocations {
  readonly logicalSize: WebGLUniformLocation | null;
  readonly fbSize: WebGLUniformLocation | null;
  readonly scaleFactor: WebGLUniformLocation | null;
  readonly time: WebGLUniformLocation | null;
  readonly cornerRadii: WebGLUniformLocation | null;
  readonly params: WebGLUniformLocation | null;
  readonly colors: WebGLUniformLocation | null;
  readonly probeDeterministic: WebGLUniformLocation | null;
  readonly pass: WebGLUniformLocation | null;
  readonly maxDisp: WebGLUniformLocation | null;
  readonly maxDispRange: WebGLUniformLocation | null;
  readonly tScale: WebGLUniformLocation | null;
  readonly centerOver: WebGLUniformLocation | null;
}

interface CompiledProgramEntry {
  readonly program: WebGLProgram;
  readonly locs: ProbeUniformLocations;
}

const transpiledSourceCache = new Map<string, string | null>();

/** Resolves a GPUI-dialect WGSL/GLSL `shade(ShaderInput)` body to GLSL ES 3.00, or `null` if incompatible. */
export function resolveShadeBodyGlsl(resolved: ResolvedShaderBackdrop): string | null {
  if (resolved.glsl && /\bvec4\s+shade\s*\(\s*ShaderInput\b/.test(resolved.glsl)) {
    return resolved.glsl;
  }
  const wgsl = resolved.wgsl;
  if (!wgsl || !/\bfn\s+shade\s*\(/.test(wgsl)) return null;
  const cached = transpiledSourceCache.get(wgsl);
  if (cached !== undefined) return cached;
  try {
    const glsl = transpileGpuiWgslToGlsl(wgsl);
    const valid = /\bvec4\s+shade\s*\(\s*ShaderInput\b/.test(glsl) ? glsl : null;
    transpiledSourceCache.set(wgsl, valid);
    return valid;
  } catch {
    transpiledSourceCache.set(wgsl, null);
    return null;
  }
}

function decodeU16(hi: number, lo: number, minV: number, maxV: number): number {
  const q = hi * 256 + lo;
  return minV + (q / 65535) * (maxV - minV);
}

function formatColorMatrix(m: readonly number[]): string | undefined {
  const identity = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  let differs = false;
  for (let i = 0; i < 9; i += 1) {
    if (Math.abs((m[i] ?? 0) - identity[i]!) > 0.004) {
      differs = true;
      break;
    }
  }
  if (!differs) return undefined;
  const f = (idx: number) => Number((m[idx] ?? 0).toFixed(5));
  return `${f(0)} ${f(1)} ${f(2)} 0 0 ${f(3)} ${f(4)} ${f(5)} 0 0 ${f(6)} ${f(7)} ${f(8)} 0 0 0 0 0 1 0`;
}

function computeTextureDims(
  w: number,
  h: number,
  scaleMult: number,
  maxDim: number,
): readonly [number, number] {
  const scaledW = Math.max(4, Math.round(w * scaleMult));
  const scaledH = Math.max(4, Math.round(h * scaleMult));
  const longest = Math.max(scaledW, scaledH);
  if (longest <= maxDim) return [scaledW, scaledH];
  const factor = maxDim / longest;
  return [Math.max(4, Math.round(scaledW * factor)), Math.max(4, Math.round(scaledH * factor))];
}

function compileGlShader(
  gl: WebGL2RenderingContext,
  type: number,
  source: string,
): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

export class WebGlShaderBackdropCompiler {
  private canvas: HTMLCanvasElement | null = null;
  private gl: WebGL2RenderingContext | null = null;
  private vao: WebGLVertexArrayObject | null = null;
  private readonly programs = new Map<string, CompiledProgramEntry | null>();
  private readonly filterCache = new Map<string, CompiledSvgBackdropFilter | null>();
  private readonly metaPixels = new Uint8Array(16 * 1 * 4);
  private readonly coarsePixels = new Uint8Array(32 * 32 * 4);

  compile(
    resolved: ResolvedShaderBackdrop,
    rawWidth: number,
    rawHeight: number,
    dpr: number,
  ): CompiledSvgBackdropFilter | null {
    const width = Math.max(2, Math.round(rawWidth));
    const height = Math.max(2, Math.round(rawHeight));
    const dprBucket = Math.min(2, Math.max(1, Math.round(dpr)));
    const key = `${resolved.signature}@${width}x${height}@${dprBucket}`;
    const cached = this.filterCache.get(key);
    if (cached !== undefined) {
      this.filterCache.delete(key);
      this.filterCache.set(key, cached);
      return cached;
    }

    const bodyGlsl = resolveShadeBodyGlsl(resolved);
    if (!bodyGlsl) {
      this.putCache(key, null);
      return null;
    }

    const gl = this.ensureContext();
    if (!gl || !this.canvas) return null;
    const entry = this.getOrCompileProgram(gl, bodyGlsl);
    if (!entry) {
      this.putCache(key, null);
      return null;
    }

    const compiled = this.runProbePipeline(gl, entry, resolved, key, width, height, dprBucket);
    this.putCache(key, compiled);
    return compiled;
  }

  dispose(): void {
    if (this.gl) {
      for (const entry of this.programs.values()) {
        if (entry) this.gl.deleteProgram(entry.program);
      }
      if (this.vao) this.gl.deleteVertexArray(this.vao);
    }
    this.programs.clear();
    this.filterCache.clear();
    this.gl = null;
    this.vao = null;
    this.canvas = null;
  }

  private putCache(key: string, value: CompiledSvgBackdropFilter | null): void {
    this.filterCache.set(key, value);
    if (this.filterCache.size > MAX_CACHE_ENTRIES) {
      const oldest = this.filterCache.keys().next().value;
      if (oldest !== undefined) this.filterCache.delete(oldest);
    }
  }

  private ensureContext(): WebGL2RenderingContext | null {
    if (this.gl && !this.gl.isContextLost()) return this.gl;
    if (typeof document === 'undefined') return null;
    this.programs.clear();
    const canvas = this.canvas ?? document.createElement('canvas');
    canvas.width = 32;
    canvas.height = 32;
    const gl = canvas.getContext('webgl2', {
      alpha: true,
      premultipliedAlpha: false,
      preserveDrawingBuffer: true,
      antialias: false,
      depth: false,
      stencil: false,
    });
    if (!gl) return null;
    this.canvas = canvas;
    this.gl = gl;
    this.vao = gl.createVertexArray();
    return gl;
  }

  private getOrCompileProgram(
    gl: WebGL2RenderingContext,
    bodyGlsl: string,
  ): CompiledProgramEntry | null {
    const existing = this.programs.get(bodyGlsl);
    if (existing !== undefined) return existing;

    const vs = compileGlShader(gl, gl.VERTEX_SHADER, PROBE_VERTEX_SHADER_GLSL);
    const fs = compileGlShader(gl, gl.FRAGMENT_SHADER, buildProbeFragmentShaderGlsl(bodyGlsl));
    if (!vs || !fs) {
      if (vs) gl.deleteShader(vs);
      if (fs) gl.deleteShader(fs);
      this.programs.set(bodyGlsl, null);
      return null;
    }

    const program = gl.createProgram();
    if (!program) {
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      return null;
    }
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    gl.deleteShader(vs);
    gl.deleteShader(fs);

    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      gl.deleteProgram(program);
      this.programs.set(bodyGlsl, null);
      return null;
    }

    const entry: CompiledProgramEntry = {
      program,
      locs: {
        logicalSize: gl.getUniformLocation(program, 'u_logical_size'),
        fbSize: gl.getUniformLocation(program, 'u_fb_size'),
        scaleFactor: gl.getUniformLocation(program, 'u_scale_factor'),
        time: gl.getUniformLocation(program, 'u_time'),
        cornerRadii: gl.getUniformLocation(program, 'u_corner_radii'),
        params: gl.getUniformLocation(program, 'u_params'),
        colors: gl.getUniformLocation(program, 'u_colors'),
        probeDeterministic: gl.getUniformLocation(program, 'u_probe_deterministic'),
        pass: gl.getUniformLocation(program, 'u_pass'),
        maxDisp: gl.getUniformLocation(program, 'u_max_disp'),
        maxDispRange: gl.getUniformLocation(program, 'u_max_disp_range'),
        tScale: gl.getUniformLocation(program, 'u_t_scale'),
        centerOver: gl.getUniformLocation(program, 'u_center_over'),
      },
    };
    this.programs.set(bodyGlsl, entry);
    return entry;
  }

  private drawPass(
    gl: WebGL2RenderingContext,
    locs: ProbeUniformLocations,
    pass: number,
    fbW: number,
    fbH: number,
    scaleFactor: number,
  ): void {
    const canvas = this.canvas!;
    if (canvas.width !== fbW || canvas.height !== fbH) {
      canvas.width = fbW;
      canvas.height = fbH;
    }
    gl.viewport(0, 0, fbW, fbH);
    gl.uniform2f(locs.fbSize, fbW, fbH);
    gl.uniform1f(locs.scaleFactor, scaleFactor);
    gl.uniform1i(locs.pass, pass);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  private runProbePipeline(
    gl: WebGL2RenderingContext,
    entry: CompiledProgramEntry,
    resolved: ResolvedShaderBackdrop,
    key: string,
    width: number,
    height: number,
    dpr: number,
  ): CompiledSvgBackdropFilter | null {
    const { program, locs } = entry;
    gl.useProgram(program);
    gl.bindVertexArray(this.vao);
    gl.disable(gl.BLEND);
    gl.disable(gl.DEPTH_TEST);
    gl.colorMask(true, true, true, true);

    const flatParams = new Float32Array(16);
    for (let i = 0; i < 16; i += 1) flatParams[i] = resolved.params[i] ?? 0;
    const flatColors = new Float32Array(16);
    for (let i = 0; i < 4; i += 1) {
      const c = resolved.colors[i] ?? [0, 0, 0, 0];
      flatColors[i * 4] = c[0];
      flatColors[i * 4 + 1] = c[1];
      flatColors[i * 4 + 2] = c[2];
      flatColors[i * 4 + 3] = c[3];
    }

    const maxDispRange = Math.max(64, Math.max(width, height) * 0.6);
    gl.uniform2f(locs.logicalSize, width, height);
    gl.uniform1f(locs.time, 0);
    gl.uniform4f(
      locs.cornerRadii,
      resolved.cornerRadii[0],
      resolved.cornerRadii[1],
      resolved.cornerRadii[2],
      resolved.cornerRadii[3],
    );
    gl.uniform4fv(locs.params, flatParams);
    gl.uniform4fv(locs.colors, flatColors);
    gl.uniform1f(locs.probeDeterministic, 1);
    gl.uniform1f(locs.maxDisp, 1);
    gl.uniform1f(locs.maxDispRange, maxDispRange);
    gl.uniform1f(locs.tScale, 1);
    gl.uniform4f(locs.centerOver, 0, 0, 0, 0);

    this.drawPass(gl, locs, 6, 16, 1, dpr);
    gl.readPixels(0, 0, 16, 1, gl.RGBA, gl.UNSIGNED_BYTE, this.metaPixels);

    const jac: number[] = Array.from({ length: 9 }, (_, i) =>
      decodeU16(this.metaPixels[i * 4]!, this.metaPixels[i * 4 + 1]!, -4, 4),
    );
    const centerOverR = this.metaPixels[9 * 4]! / 255;
    const centerOverG = this.metaPixels[9 * 4 + 1]! / 255;
    const centerOverB = this.metaPixels[9 * 4 + 2]! / 255;
    const centerOverA = this.metaPixels[9 * 4 + 3]! / 255;
    const tInt = decodeU16(this.metaPixels[10 * 4]!, this.metaPixels[10 * 4 + 1]!, 0, 4);
    const centerAlpha = this.metaPixels[10 * 4 + 2]! / 255;
    const centerAddMax =
      Math.max(
        this.metaPixels[11 * 4]!,
        this.metaPixels[11 * 4 + 1]!,
        this.metaPixels[11 * 4 + 2]!,
      ) / 255;

    const tScale = Math.max(1, tInt);
    const normMatrix =
      centerAlpha > 0.01 && tInt > 0.01
        ? jac.map((v) => (tInt <= 1 ? v / tInt : v))
        : [1, 0, 0, 0, 1, 0, 0, 0, 1];
    const colorMatrix = formatColorMatrix(normMatrix);

    gl.uniform1f(locs.tScale, tScale);
    gl.uniform4f(locs.centerOver, centerOverR, centerOverG, centerOverB, centerOverA);
    this.drawPass(gl, locs, 0, 32, 32, dpr);
    gl.readPixels(0, 0, 32, 32, gl.RGBA, gl.UNSIGNED_BYTE, this.coarsePixels);

    let maxDispNorm = 0;
    let maxChromaNorm = 0;
    let maxOverDiff = 0;
    let maxAdd = centerAddMax;
    for (let i = 0; i < this.coarsePixels.length; i += 4) {
      if (this.coarsePixels[i]! > maxDispNorm) maxDispNorm = this.coarsePixels[i]!;
      if (this.coarsePixels[i + 1]! > maxChromaNorm) maxChromaNorm = this.coarsePixels[i + 1]!;
      if (this.coarsePixels[i + 2]! > maxOverDiff) maxOverDiff = this.coarsePixels[i + 2]!;
      const addVal = this.coarsePixels[i + 3]! / 255;
      if (addVal > maxAdd) maxAdd = addVal;
    }

    const rawMaxDisp = (maxDispNorm / 255) * maxDispRange;
    const rawMaxChroma = (maxChromaNorm / 255) * 32;
    const maxDisp = rawMaxDisp > 0.05 ? Number((rawMaxDisp * 1.08 + 0.5).toFixed(3)) : 0;
    const scale = maxDisp > 0 ? Number((maxDisp * (255 / 127)).toFixed(4)) : 0;
    const hasChroma = maxDisp > 0 && rawMaxChroma > 0.15;
    const overlayVaries = maxOverDiff / 255 > 0.006;
    const hasAdditive = maxAdd > 0.005;

    let dispGUrl: string | undefined;
    let dispRUrl: string | undefined;
    let dispBUrl: string | undefined;
    if (maxDisp > 0) {
      const [dispW, dispH] = computeTextureDims(width, height, 1, MAX_DISP_TEX_DIM);
      gl.uniform1f(locs.maxDisp, maxDisp);
      this.drawPass(gl, locs, 1, dispW, dispH, dispW / width);
      dispGUrl = this.canvas!.toDataURL('image/png');
      if (hasChroma) {
        this.drawPass(gl, locs, 2, dispW, dispH, dispW / width);
        dispRUrl = this.canvas!.toDataURL('image/png');
        this.drawPass(gl, locs, 3, dispW, dispH, dispW / width);
        dispBUrl = this.canvas!.toDataURL('image/png');
      }
    }

    let overlayUrl: string | undefined;
    let uniformOverlay: UniformOverlaySpec | undefined;
    if (overlayVaries) {
      const [ovW, ovH] = computeTextureDims(width, height, dpr, MAX_OVERLAY_TEX_DIM);
      this.drawPass(gl, locs, 4, ovW, ovH, ovW / width);
      overlayUrl = this.canvas!.toDataURL('image/png');
    } else if (centerOverA > 0.002) {
      const r = Math.round(Math.min(1, centerOverR / centerOverA) * 255);
      const g = Math.round(Math.min(1, centerOverG / centerOverA) * 255);
      const b = Math.round(Math.min(1, centerOverB / centerOverA) * 255);
      uniformOverlay = { rgb: `rgb(${r}, ${g}, ${b})`, opacity: Number(centerOverA.toFixed(4)) };
    }

    let additiveUrl: string | undefined;
    if (hasAdditive) {
      const [addW, addH] = computeTextureDims(width, height, dpr, MAX_OVERLAY_TEX_DIM);
      this.drawPass(gl, locs, 5, addW, addH, addW / width);
      additiveUrl = this.canvas!.toDataURL('image/png');
    }

    if (!dispGUrl && !colorMatrix && !overlayUrl && !uniformOverlay && !additiveUrl) {
      return null;
    }

    return {
      key,
      width,
      height,
      scale,
      ...(dispGUrl ? { dispGUrl } : {}),
      ...(dispRUrl ? { dispRUrl } : {}),
      ...(dispBUrl ? { dispBUrl } : {}),
      ...(colorMatrix ? { colorMatrix } : {}),
      ...(uniformOverlay ? { uniformOverlay } : {}),
      ...(overlayUrl ? { overlayUrl } : {}),
      ...(additiveUrl ? { additiveUrl } : {}),
    };
  }
}
