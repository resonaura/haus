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

/** React sets every style through `src/screen/old/style.ts`, which knows older words for them. */
const ownStyles = (): Plugin => ({
  name: 'haus-own-styles',
  transform(code, id) {
    if (!/react-dom-client\.production\.js/.test(id)) return undefined;
    let found = 0;
    const own = code.replace(
      /\((style|node)\[styleName\] = ((?:\("" \+ value\)\.trim\(\))|value \+ "px"|"")\)/g,
      (_all, style: string, value: string) => {
        found++;
        return `window.hausStyle(${style}, styleName, ${value})`;
      },
    );
    if (found !== 4) this.error(`React sets styles in ${found} places and not in 4.`);
    return { code: own, map: null };
  },
});

/** The TV view for browsers before Chromium 85. The hub serves it at `/tv-old/index.html`. */
export default defineConfig(
  mergeConfig(screen, {
    root: 'screen/old',
    plugins: [ownAddress(), ownStyles(), es5()],
    build: { outDir: '../../dist/tv-old' },
  }),
);
