/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { createHash } from 'node:crypto';
import { availableParallelism, homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  BrandIconCache,
  resolveCoreBrandIconWithMeta as resolveBrandIconWithMeta,
  type BrandIconHint,
  type BrandIconKind,
} from '@haus/core/brands';
import {
  resolveIconTintColor,
  type IconAppearance,
  type ResolvedIconStyle,
  type ResolvedIconVariation,
} from '@kgx/icons';
import { encodePngRgba } from '@kgx/icons/node';
import { createNodeBrandLocalLookup, HausIconService } from '@haus/icons/node';

export interface HostBrandTileStyle {
  readonly appearance: IconAppearance;
  readonly variation: ResolvedIconVariation;
  readonly tintHex: string;
  readonly size: number;
}

export interface HostBrandTileResult {
  readonly dataUri?: string | null;
  readonly rendered?: boolean;
  readonly layout?: 'fill' | 'inset';
  readonly revision?: string;
}

export interface HostRenderedBrandTile {
  readonly dataUrl: string;
  readonly layout: 'fill' | 'inset';
}

export type HostSvgRasterizer = (
  dataUri: string,
  size: number,
) => Promise<{
  readonly straightRgba: Uint8Array | Uint8ClampedArray;
  readonly width: number;
  readonly height: number;
} | null>;

export function resolveHostBrandCacheRoot(): string {
  const override = process.env.HAUS_ICON_CACHE_DIR?.trim();
  if (override) return override;
  try {
    const home = homedir();
    if (home) {
      if (process.platform === 'darwin') {
        return join(home, 'Library', 'Caches', 'Haus', 'brand-icons');
      }
      if (process.platform === 'win32') {
        const localAppData = process.env.LOCALAPPDATA?.trim() || join(home, 'AppData', 'Local');
        return join(localAppData, 'Haus', 'Cache', 'brand-icons');
      }
      const xdg = process.env.XDG_CACHE_HOME?.trim() || join(home, '.cache');
      return join(xdg, 'haus', 'brand-icons');
    }
  } catch {
    // Fall back to OS temp cache when home directory cannot be resolved.
  }
  return join(tmpdir(), 'haus-brand-icons');
}

let sharedRenderService: HausIconService | null = null;
const sharedSourceCache = new BrandIconCache(1200);
const sharedLocalLookup = createNodeBrandLocalLookup({});

/**
 * Shared Node/Bun `HausIconService` backed by the native C++20
 * `haus-icon-worker` (with automatic TS fallback) and persistent `VersionedIconCache`.
 */
export function getHostIconRenderService(): HausIconService {
  if (!sharedRenderService) {
    const cpus = availableParallelism();
    sharedRenderService = new HausIconService({
      cacheRoot: resolveHostBrandCacheRoot(),
      tileSize: 256,
      concurrency: cpus <= 4 ? 2 : 6,
      workerThreads: cpus <= 4 ? 2 : 4,
    });
  }
  return sharedRenderService;
}

async function ensureRasterPngDataUri(
  dataUri: string | null,
  rasterizeSvg?: HostSvgRasterizer,
): Promise<string | null> {
  if (!dataUri || !rasterizeSvg) return dataUri;
  if (!dataUri.startsWith('data:image/svg+xml') && !/\.svg(?:[?#]|$)/i.test(dataUri)) {
    return dataUri;
  }
  const raster = await rasterizeSvg(dataUri, 512);
  if (!raster) return dataUri;
  const png = encodePngRgba(raster.straightRgba, raster.width, raster.height);
  return `data:image/png;base64,${png.toString('base64')}`;
}

function sourceKeyFor(kind: BrandIconKind, id: string, hint?: BrandIconHint): string {
  const hintKey = `${hint?.supportedBy ?? ''}:${hint?.repositoryUrl ?? ''}:${hint?.repository ?? ''}:${hint?.addonSlug ?? ''}:${hint?.addonConfigPath ?? ''}`;
  return `${kind}:${id}:${hintKey}`;
}

export async function resolveHostLocalBrandTile(
  kind: BrandIconKind,
  id: string,
  style: HostBrandTileStyle,
  hint?: BrandIconHint,
  options?: {
    readonly fetchSourceOverride?: () => Promise<{
      readonly dataUri: string | null;
      readonly isFallback: boolean;
    }>;
    readonly rasterizeSvg?: HostSvgRasterizer;
  },
): Promise<HostBrandTileResult | null> {
  try {
    const service = getHostIconRenderService();
    const result = await service.resolveTile({
      source: {
        key: sourceKeyFor(kind, id, hint),
        label: hint?.name ?? id,
        fetchSource: async () => {
          const fetched = options?.fetchSourceOverride
            ? await options.fetchSourceOverride()
            : await resolveBrandIconWithMeta({
                kind,
                id,
                dark: false,
                hint,
                cache: sharedSourceCache,
                readLocalIcon: sharedLocalLookup,
              });
          const rasterized = await ensureRasterPngDataUri(fetched.dataUri, options?.rasterizeSvg);
          return { dataUri: rasterized, isFallback: fetched.isFallback };
        },
      },
      appearance: style.appearance,
      variation: style.variation,
      tintHex: resolveIconTintColor(style.tintHex),
      displaySize: style.size,
    });
    if (!result.dataUri) return null;
    return {
      dataUri: result.dataUri,
      rendered: result.rendered,
      layout: result.layout,
      revision: result.revision,
    };
  } catch {
    return null;
  }
}

export async function resolveHostLocalBrandSource(
  kind: BrandIconKind,
  id: string,
  dark: boolean,
  hint?: BrandIconHint,
): Promise<string | null> {
  try {
    const res = await resolveBrandIconWithMeta({
      kind,
      id,
      dark,
      hint,
      cache: sharedSourceCache,
      readLocalIcon: sharedLocalLookup,
    });
    return res.dataUri;
  } catch {
    return null;
  }
}

export async function renderHostLocalBrandTile(
  rawSource: string,
  style: ResolvedIconStyle,
  size = 44,
  rasterizeSvg?: HostSvgRasterizer,
): Promise<HostRenderedBrandTile | null> {
  if (!rawSource) return null;
  try {
    const service = getHostIconRenderService();
    const digest = createHash('sha256').update(rawSource).digest('hex').slice(0, 24);
    const result = await service.resolveTile({
      source: {
        key: `raw:${digest}`,
        fetchSource: async () => ({
          dataUri: await ensureRasterPngDataUri(rawSource, rasterizeSvg),
          isFallback: false,
        }),
      },
      appearance: style.appearance,
      variation: style.variation,
      tintHex: resolveIconTintColor(style.tintHex),
      displaySize: size,
    });
    if (!result.rendered || !result.dataUri) return null;
    return { dataUrl: result.dataUri, layout: result.layout };
  } catch {
    return null;
  }
}
