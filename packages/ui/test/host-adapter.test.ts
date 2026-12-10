/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

describe('@haus/ui adapter-driven TSX + pure TS style system', () => {
  it('keeps raw HTML/SVG/media JSX inside the DOM host across app and shared components', () => {
    const desktopRendererDir = resolve(
      import.meta.dirname,
      '../../../apps/desktop/src/electron/renderer/src',
    );
    const collectTsx = (dir: string): string[] => {
      const result: string[] = [];
      for (const entry of readdirSync(dir)) {
        const full = join(dir, entry);
        if (statSync(full).isDirectory()) result.push(...collectTsx(full));
        else if (full.endsWith('.tsx')) result.push(full);
      }
      return result;
    };
    const tsxFiles = [
      ...collectTsx(desktopRendererDir),
      ...collectTsx(resolve(desktopRendererDir, '../../../gpui')),
      ...collectTsx(resolve(import.meta.dirname, '../../../apps/web/src')),
      ...collectTsx(resolve(import.meta.dirname, '../src/components')),
      ...collectTsx(resolve(import.meta.dirname, '../src/web')),
    ];
    expect(tsxFiles.length).toBeGreaterThanOrEqual(200);
    const jsxHtmlOrSvgPattern =
      /<\/?(div|span|p|a|button|input|select|option|textarea|label|form|section|header|footer|main|aside|nav|article|h[1-6]|ul|ol|li|dl|dt|dd|table|thead|tbody|tr|th|td|colgroup|col|fieldset|legend|img|svg|path|circle|rect|line|polyline|polygon|g|defs|linearGradient|radialGradient|stop|clipPath|mask|text|video|canvas|audio|iframe|details|summary|dialog|hr|br|pre|code|strong|em|small|b|i|u|kbd|time|output|datalist|meter|progress)(?=[\s/>])/;

    for (const file of tsxFiles) {
      const stripped = readFileSync(file, 'utf8').replace(
        /\/\*[\s\S]*?\*\/|`(?:\\.|[^`\\])*`|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\/\/.*$/gm,
        '',
      );
      expect(
        stripped,
        `${file} must render through @haus/ui adapter primitives with zero raw HTML/SVG/media JSX`,
      ).not.toMatch(jsxHtmlOrSvgPattern);
    }
  });
});
