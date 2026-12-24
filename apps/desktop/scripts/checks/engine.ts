/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/**
 * `bun --preload` for checks that drive a window that is not on the screen. The published engine
 * has no such windows, so `KGX_TEST_ENGINE` names one that was built from the same commit with
 * them. Every package made with NAPI-RS reads the variable below, so only the engine gets to see it.
 */
const VARIABLE = 'NAPI_RS_NATIVE_LIBRARY_PATH';
const engine = process.env.KGX_TEST_ENGINE;
if (engine) {
  process.env[VARIABLE] = engine;
  await import('@kgx/native');
  delete process.env[VARIABLE];
}
export {};
