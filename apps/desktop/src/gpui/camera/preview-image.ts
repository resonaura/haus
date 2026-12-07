/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  demoCameraFallbackSvgDataUri,
  resolveDemoSceneKey,
  type DemoSceneKey,
} from '@haus/core/transport';

const embeddedDemoAssets: Partial<Record<DemoSceneKey, string>> = {};
const cachedAssets = new Map<DemoSceneKey, string>();

function candidateImagePath(key: DemoSceneKey): string | undefined {
  const filename = `${key}.jpg`;
  const moduleDir = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    resolve(moduleDir, '../../electron/renderer/public/images', filename),
    resolve(process.cwd(), 'apps/desktop/src/electron/renderer/public/images', filename),
    resolve(process.cwd(), 'src/electron/renderer/public/images', filename),
    join(dirname(process.execPath), 'images', filename),
  ];
  return candidates.find((path) => existsSync(path));
}

export function demoCameraPreviewSrc(demoScene: string | undefined, index = 0): string {
  const key = resolveDemoSceneKey(demoScene, index);
  const embedded = embeddedDemoAssets[key];
  if (embedded) return embedded;
  const cached = cachedAssets.get(key);
  if (cached) return cached;
  const assetPath = candidateImagePath(key);
  if (assetPath) {
    try {
      const encoded = `data:image/jpeg;base64,${readFileSync(assetPath).toString('base64')}`;
      cachedAssets.set(key, encoded);
      return encoded;
    } catch {
      /* Fall back cleanly to synthesized preview gradient when asset is external or unreadable. */
    }
  }
  const fallback = demoCameraFallbackSvgDataUri(key, index);
  cachedAssets.set(key, fallback);
  return fallback;
}
