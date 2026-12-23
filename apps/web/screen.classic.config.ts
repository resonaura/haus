/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { defineConfig } from 'vite';
import { es5 } from './scripts/screen/es5.js';

/** The simple page for TVs of 2011 to 2015. The hub serves it at `/tv-classic/index.html`. */
export default defineConfig({
  plugins: [es5()],
  publicDir: 'screen/classic',
  build: {
    outDir: 'dist/tv-classic',
    emptyOutDir: true,
    modulePreload: false,
    rolldownOptions: {
      input: 'src/screen/classic/main.ts',
      output: { format: 'iife', entryFileNames: 'classic.js' },
    },
  },
});
