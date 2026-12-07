/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { resolve } from 'node:path';
import { defineConfig, externalizeDepsPlugin } from 'electron-vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  main: {
    // Bundle shared workspace packages that may be edited during dev so main stays in sync.
    plugins: [
      externalizeDepsPlugin({
        exclude: ['@haus/core', '@haus/ipc', '@haus/icons', '@haus/host', '@haus/ha'],
      }),
    ],
    build: {
      rollupOptions: {
        input: { index: resolve('src/electron/main/index.ts') },
        output: { format: 'es' },
      },
    },
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    build: {
      rollupOptions: {
        input: { index: resolve('src/electron/preload/index.ts') },
        // Electron sandboxed preloads execute as CommonJS; ESM preloads fail with sandbox: true.
        output: { format: 'cjs', entryFileNames: '[name].cjs' },
      },
    },
  },
  renderer: {
    root: resolve('src/electron/renderer'),
    build: {
      rollupOptions: {
        input: {
          index: resolve('src/electron/renderer/index.html'),
          recovery: resolve('src/electron/renderer/recovery.html'),
        },
      },
    },
    plugins: [
      react(),
      tailwindcss(),
      {
        name: 'haus-electron-csp',
        apply: 'build',
        transformIndexHtml(html, ctx) {
          const isRecovery = ctx.path.endsWith('recovery.html');
          const policy = isRecovery
            ? "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'none'"
            : "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: haus-media:; media-src 'self' blob: haus-media:; connect-src 'self' haus-media: blob: data:; worker-src 'self' blob:; font-src 'self' data:";
          return html.replace(
            '<meta charset="UTF-8" />',
            `<meta charset="UTF-8" />\n    <meta http-equiv="Content-Security-Policy" content="${policy}" />`,
          );
        },
      },
    ],
    resolve: { alias: { '@': resolve('src/electron/renderer/src') } },
  },
});
