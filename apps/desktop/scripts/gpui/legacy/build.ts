/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { build, file, type BunPlugin } from 'bun';
import { requireGpuiBun } from '../../../src/gpui/bun.js';

requireGpuiBun();

const SHIMMED_PACKAGES = new Set<string>([
  '@gpuix/native',
  '@napi-rs/canvas',
  '@napi-rs/keyring',
  'koffi',
  'bufferutil',
  'utf-8-validate',
]);

const BARE_NODE_BUILTINS = new Set<string>([
  'assert',
  'buffer',
  'child_process',
  'crypto',
  'dgram',
  'dns',
  'dns/promises',
  'events',
  'fs',
  'fs/promises',
  'http',
  'https',
  'module',
  'net',
  'os',
  'path',
  'process',
  'stream',
  'stream/promises',
  'timers',
  'timers/promises',
  'tls',
  'url',
  'util',
  'worker_threads',
  'zlib',
]);

const DEMO_PREVIEW_MODULE = /[\\/]src[\\/]gpui[\\/]camera[\\/]preview-image\.ts$/;
const CANVAS_2D_MODULE = /[\\/]packages[\\/]ui[\\/]src[\\/]gpui[\\/]canvas[\\/]canvas-2d\.ts$/;

function isShimmedSpecifier(specifier: string): boolean {
  return (
    SHIMMED_PACKAGES.has(specifier) ||
    specifier.startsWith('node:') ||
    BARE_NODE_BUILTINS.has(specifier)
  );
}

function createLegacyShimPlugin(desktopRoot: string): BunPlugin {
  return {
    name: 'haus-legacy-xp-shims',
    setup(builder) {
      builder.onResolve({ filter: /.*/ }, ({ path }) => {
        if (!isShimmedSpecifier(path)) return undefined;
        return { path, namespace: 'haus-legacy-shim' };
      });

      builder.onLoad({ filter: /.*/, namespace: 'haus-legacy-shim' }, ({ path }) => {
        if (path === 'node:module' || path === 'module') {
          return {
            contents:
              'export function createRequire() { return globalThis.__hausRequire; }\n' +
              'export const builtinModules = [];\n' +
              'export default { createRequire, builtinModules };\n',
            loader: 'js',
          };
        }
        return {
          contents: `module.exports = globalThis.__hausRequire(${JSON.stringify(path)});`,
          loader: 'js',
        };
      });

      builder.onLoad({ filter: DEMO_PREVIEW_MODULE }, async ({ path }) => {
        const source = await file(path).text();
        const entries = (['entryway', 'garden', 'living-room'] as const).map((key) => {
          const encoded = readFileSync(
            resolve(desktopRoot, 'src/electron/renderer/public/images', `${key}.jpg`),
          ).toString('base64');
          return `${JSON.stringify(key)}: ${JSON.stringify(`data:image/jpeg;base64,${encoded}`)}`;
        });
        const contents = source.replace(
          'const embeddedDemoAssets: Partial<Record<DemoSceneKey, string>> = {};',
          `const embeddedDemoAssets: Partial<Record<DemoSceneKey, string>> = { ${entries.join(', ')} };`,
        );
        if (contents === source) {
          throw new Error(`Could not inline demo camera JPEGs into ${path}`);
        }
        return { contents, loader: 'ts' };
      });

      builder.onLoad({ filter: CANVAS_2D_MODULE }, async ({ path }) => {
        const source = await file(path).text();
        const contents = source.replace(
          "return import.meta.resolve('@napi-rs/canvas');",
          'return undefined;',
        );
        return { contents, loader: 'ts' };
      });
    },
  };
}

function sanitizeForQuickJsScript(rawJs: string): string {
  const withoutImportMeta = rawJs
    .replace(/\bimport\.meta\.url\b/g, JSON.stringify('file:///haus-legacy-bundle.js'))
    .replace(/\bimport\.meta\.dirname\b/g, JSON.stringify('/'))
    .replace(/\bimport\.meta\.filename\b/g, JSON.stringify('/haus-legacy-bundle.js'))
    .replace(/\bimport\.meta\.resolve\s*\([^)]*\)/g, 'undefined');

  if (/\bimport\.meta\b/.test(withoutImportMeta)) {
    const idx = withoutImportMeta.indexOf('import.meta');
    const snippet = withoutImportMeta.slice(Math.max(0, idx - 60), idx + 80);
    throw new Error(`Residual import.meta expression found in legacy bundle: ${snippet}`);
  }

  return `(async () => {\n${withoutImportMeta}\n})();\n`;
}

async function main(): Promise<void> {
  const scriptDir = import.meta.dirname;
  const desktopRoot = resolve(scriptDir, '../../..');
  const outDir = resolve(desktopRoot, 'out/gpui-legacy');
  const outJs = resolve(outDir, 'haus-legacy-bundle.js');
  const outGz = resolve(outDir, 'haus-legacy-bundle.js.gz');
  const minify = !process.argv.includes('--no-minify');

  const result = await build({
    entrypoints: [resolve(desktopRoot, 'src/gpui/index.tsx')],
    target: 'node',
    format: 'esm',
    splitting: false,
    minify,
    conditions: ['development'],
    define: {
      'process.env.NODE_ENV': '"production"',
      'import.meta.url': '"file:///haus-legacy-bundle.js"',
    },
    plugins: [createLegacyShimPlugin(desktopRoot)],
  });

  if (!result.success) {
    for (const log of result.logs) console.error(log);
    throw new Error('Failed to build Haus legacy Windows GPUIX bundle.');
  }

  const artifact = result.outputs[0];
  if (!artifact) {
    throw new Error('Bun.build produced no output artifact.');
  }

  const rawText = await artifact.text();
  const wrapped = sanitizeForQuickJsScript(rawText);
  const gzipped = gzipSync(Buffer.from(wrapped, 'utf8'), { level: 9 });

  mkdirSync(dirname(outJs), { recursive: true });
  writeFileSync(outJs, wrapped, 'utf8');
  writeFileSync(outGz, gzipped);

  const rawKb = (Buffer.byteLength(wrapped, 'utf8') / 1024).toFixed(1);
  const gzKb = (gzipped.byteLength / 1024).toFixed(1);
  console.log(`Built legacy GPUIX bundle: ${outJs} (${rawKb} KB, gzip ${gzKb} KB)`);
}

await main();
