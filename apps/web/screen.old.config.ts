/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { defineConfig, mergeConfig, type Plugin } from 'vite';
import screen from './screen.config.js';
import { es5 } from './scripts/screen/es5.js';

/** This build lies beside the other one. Only here is the address another, so that one stays as it is. */
const ownAddress = (): Plugin => ({
  name: 'haus-own-address',
  enforce: 'pre',
  transform(code, id) {
    if (!id.endsWith('/src/screen/address.ts')) return undefined;
    const own = code.replaceAll('/tv/index.html', '/tv-old/index.html');
    if (own === code) this.error('address.ts has no address of the page any more.');
    return { code: own, map: null };
  },
});

/** The TV view for browsers before Chromium 85. The hub serves it at `/tv-old/index.html`. */
export default defineConfig(
  mergeConfig(screen, {
    root: 'screen/old',
    plugins: [ownAddress(), es5()],
    build: { outDir: '../../dist/tv-old' },
  }),
);
