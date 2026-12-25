/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/** KGX 0.1.0-alpha.5: WebGL asks macOS for a graphics card, and a virtual Mac has none for OpenGL. */
import { createNativeCanvas } from '@kgx/renderer-canvas';

let reason = '';
try {
  if (!createNativeCanvas(16, 16).getContext('webgl2')) reason = 'no context';
} catch (error) {
  reason = String(error);
}
console.log(reason || 'A WebGL context was made');
process.exit(reason ? 1 : 0);
