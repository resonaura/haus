/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';
import { plainStyles } from './scripts/screen/css.js';

/** The oldest browser of a TV that Haus is made for: Samsung 2022. LG 2022 has 87. */
export const OLDEST_ENGINE = 'chrome85';

/**
 * A page of a package is a file, and a browser loads no modules and nothing with `crossorigin`
 * from there. So the script is an ordinary one that waits for the page.
 */
const ordinaryScript = (): Plugin => ({
  name: 'haus-ordinary-script',
  enforce: 'post',
  transformIndexHtml: (html) =>
    html
      .replace(/<script type="module" crossorigin/g, '<script defer')
      .replace(/<link rel="stylesheet" crossorigin/g, '<link rel="stylesheet"'),
});

/** KGX resets the styles of the browser with `:where()`, which is newer than the oldest engine. */
const plainCss = (): Plugin => ({
  name: 'haus-plain-css',
  transform: (code) =>
    code.includes(':where(') ? { code: plainStyles(code), map: null } : undefined,
});

/** The TV page. The hub serves it at `/tv/index.html`, and the packages for TVs contain it too. */
export default defineConfig({
  root: 'screen',
  base: './',
  publicDir: false,
  plugins: [react(), plainCss(), ordinaryScript()],
  build: {
    outDir: '../dist/tv',
    emptyOutDir: true,
    sourcemap: false,
    target: OLDEST_ENGINE,
    cssTarget: OLDEST_ENGINE,
    modulePreload: false,
    rolldownOptions: { output: { format: 'iife', codeSplitting: false } },
  },
});
