/* @jsxImportSource @kgx/react */
/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { UiContentHost } from '@kgx/host';
import { KGX_CANVAS_HOST } from '@kgx/renderer-canvas';
import { KGX_CONTENT_HOST } from '@kgx/renderer-native';
import { GpuiCameraFilmstrip } from './filmstrip/view.js';

/** The native-engine content host for Haus: KGX's leaves, canvases, and the recording timeline. */
export const HAUS_CONTENT_HOST: UiContentHost = {
  ...KGX_CONTENT_HOST,
  ...KGX_CANVAS_HOST,
  renderCameraFilmstrip: (props, context) => (
    <GpuiCameraFilmstrip
      props={props}
      reducedMotion={context.viewport.reducedMotion}
      dpr={context.viewport.dpr}
    />
  ),
};
