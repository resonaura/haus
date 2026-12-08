/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const hubTarget = process.env.HAUS_HUB_URL?.trim() || 'http://127.0.0.1:8790';
const bonjourStubPath = fileURLToPath(new URL('./src/api/bonjour-stub.ts', import.meta.url));

export default defineConfig({
  base: '/',
  plugins: [react()],
  resolve: {
    alias: {
      'bonjour-service': bonjourStubPath,
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: false,
    target: 'es2022',
  },
  server: {
    port: 5174,
    strictPort: true,
    proxy: {
      '/api': {
        target: hubTarget,
        changeOrigin: false,
        ws: true,
      },
      '/health': {
        target: hubTarget,
        changeOrigin: false,
      },
    },
  },
});
