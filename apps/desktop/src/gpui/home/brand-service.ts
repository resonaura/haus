/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import type { BrandIconHint, BrandIconKind } from '@haus/core/brands';
import {
  getHostIconRenderService,
  renderHostLocalBrandTile,
  resolveHostLocalBrandSource,
  resolveHostLocalBrandTile,
} from '@haus/host/runtime/brand-icons';
import type { HostHomeBrandIconsContext } from '@haus/host/runtime/state';
import type { ResolvedIconStyle } from '@haus/icons';
import type {
  BrandIconPort,
  BrandIconTileResult,
  BrandIconTileStyleRequest,
  RenderedBrandTile,
} from '@haus/ui/components';
import {
  applyBrandIconDropShadow,
  createGpuiBrandIconPort,
  rasterizeBrandSource,
} from '@haus/ui/gpui';

export { getHostIconRenderService as getGpuiIconRenderService };

export function resolveGpuiLocalBrandTile(
  kind: BrandIconKind,
  id: string,
  style: BrandIconTileStyleRequest,
  hint?: BrandIconHint,
  fetchSourceOverride?: () => Promise<{
    readonly dataUri: string | null;
    readonly isFallback: boolean;
  }>,
): Promise<BrandIconTileResult | null> {
  return resolveHostLocalBrandTile(kind, id, style, hint, {
    fetchSourceOverride,
    rasterizeSvg: rasterizeBrandSource,
  });
}

export function resolveGpuiLocalBrandSource(
  kind: BrandIconKind,
  id: string,
  dark: boolean,
  hint?: BrandIconHint,
): Promise<string | null> {
  return resolveHostLocalBrandSource(kind, id, dark, hint);
}

export function renderGpuiLocalBrandTile(
  rawSource: string,
  style: ResolvedIconStyle,
  size = 44,
): Promise<RenderedBrandTile | null> {
  return renderHostLocalBrandTile(rawSource, style, size, rasterizeBrandSource);
}

export function createGpuiStandaloneBrandIconPort(): BrandIconPort {
  return createGpuiBrandIconPort({
    resolveTile: (kind, id, style, hint) => resolveGpuiLocalBrandTile(kind, id, style, hint),
    resolveSource: (kind, id, dark, hint) => resolveGpuiLocalBrandSource(kind, id, dark, hint),
    renderLocalTile: renderGpuiLocalBrandTile,
    applyTileShadow: applyBrandIconDropShadow,
  });
}

export function createGpuiBrandIconsBridge(options: HostHomeBrandIconsContext): BrandIconPort {
  return createGpuiBrandIconPort({
    resolveTile: async (kind, id, style, hint) => {
      if (options.isConnected()) {
        if (options.sessionKind() === 'haus-hub') {
          const hubTile = await options.hubConnection.brandIconTile(kind, id, style, hint);
          if (hubTile?.rendered && hubTile.dataUri) return hubTile;
          if (hubTile?.dataUri) {
            const localTile = await resolveGpuiLocalBrandTile(kind, id, style, hint, async () => ({
              dataUri: hubTile.dataUri ?? null,
              isFallback: Boolean(hubTile.dataUri?.startsWith('data:image/svg+xml;')),
            }));
            return localTile
              ? {
                  dataUri: localTile.dataUri,
                  rendered: localTile.rendered,
                  layout: localTile.layout,
                  ...(hubTile.revision ? { revision: hubTile.revision } : {}),
                }
              : null;
          }
          const fallbackTile = await resolveGpuiLocalBrandTile(kind, id, style, hint);
          return fallbackTile
            ? {
                dataUri: fallbackTile.dataUri,
                rendered: fallbackTile.rendered,
                layout: fallbackTile.layout,
              }
            : null;
        } else if (options.haConnection) {
          const haConn = options.haConnection;
          return resolveGpuiLocalBrandTile(kind, id, style, hint, async () => {
            const raw = await haConn.brandIcon(kind, id, false, hint);
            return {
              dataUri: raw,
              isFallback: Boolean(raw?.startsWith('data:image/svg+xml;')),
            };
          });
        }
      }
      return resolveGpuiLocalBrandTile(kind, id, style, hint);
    },
    resolveSource: async (kind, id, dark, hint) => {
      if (options.isConnected()) {
        const remote =
          options.sessionKind() === 'home-assistant' && options.haConnection
            ? await options.haConnection.brandIcon(kind, id, dark, hint)
            : await options.hubConnection.brandIcon(kind, id, dark, hint);
        if (remote) return remote;
      }
      return resolveGpuiLocalBrandSource(kind, id, dark, hint);
    },
    renderLocalTile: renderGpuiLocalBrandTile,
    applyTileShadow: applyBrandIconDropShadow,
    subscribeInvalidation: options.subscribeInvalidation,
  });
}
