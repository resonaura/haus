/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { encodePngRgba } from '@kgx/icons/node';
import { afterEach, expect, it } from 'vitest';
import { HausIconService, PillowDecoder } from '../src/node/index.js';

const root = mkdtempSync(join(tmpdir(), 'haus-icons-'));
afterEach(() => rmSync(root, { recursive: true, force: true }));

it('draws with the worker of Haus and keeps what it drew', async () => {
  const png = encodePngRgba(new Uint8Array(64 * 64 * 4).fill(200), 64, 64).toString('base64');
  let fetches = 0;
  const service = new HausIconService({ cacheRoot: root, tileSize: 64 });
  await service.init();
  const draw = (appearance: 'default' | 'clear') =>
    service.resolveTile({
      source: {
        key: 'integration:hue',
        fetchSource: () => {
          fetches += 1;
          return Promise.resolve({ dataUri: `data:image/png;base64,${png}`, isFallback: false });
        },
      },
      appearance,
      variation: 'dark',
      tintHex: '#0a84ff',
    });
  expect(await draw('default')).toMatchObject({ rendered: true, cacheHit: false });
  expect(await draw('clear')).toMatchObject({ rendered: true, cacheHit: true });
  expect(fetches).toBe(1);
  // The name of the cache follows the engine, so this also tells which one drew.
  expect(service.getStatus().version).toMatch(/-cpp-[0-9a-f]{8}$/);
  await service.dispose();
});

it('leaves an SVG to the client', async () => {
  const decoder = new PillowDecoder();
  expect(await decoder.decode(Buffer.from('<svg/>'), 'image/svg+xml')).toBeNull();
  decoder.dispose();
});
