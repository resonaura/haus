/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

export { WebGlShaderBackdropCompiler, resolveShadeBodyGlsl } from './compiler.js';
export { DomShaderBox, DomShaderPressable } from './dom-elements.js';
export { GPUI_SHADER_GLSL_PRELUDE } from './glsl-prelude.js';
export {
  DomShaderBackdropManager,
  getDomShaderBackdropManager,
  notifyDomShaderBackdrop,
  supportsSvgBackdropFilter,
  useDomShaderBackdrop,
} from './manager.js';
export { PROBE_VERTEX_SHADER_GLSL, buildProbeFragmentShaderGlsl } from './probe-glsl.js';
export {
  buildSvgFilterPrimitives,
  populateSvgFilterElement,
  type CompiledSvgBackdropFilter,
  type SvgPrimitiveDescriptor,
  type UniformOverlaySpec,
} from './svg-filter.js';
export {
  resolveShaderBackdrop,
  type ResolvedLiquidGlassParams,
  type ResolvedShaderBackdrop,
  type RgbaFloatTuple,
} from './uniforms.js';
export { transpileGpuiWgslToGlsl } from './wgsl-to-glsl.js';
