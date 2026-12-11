/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

// The shader pipeline cases live in KazumiGX (renderer-dom `shader`, renderer-native `backdrop`,
// ui `glass`); this one covers Haus's own dock.

import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { KgxUiProvider } from '@kgx/ui';
import { HomeCategoryDock } from '../../src/components/index.js';

describe('HomeCategoryDock Liquid Glass', () => {
  it('isolates the dock backdrop on a sibling layer behind its content and lenses', () => {
    const dockMarkup = renderToStaticMarkup(
      React.createElement(
        KgxUiProvider,
        { mode: 'dark' },
        React.createElement(HomeCategoryDock, {
          categories: [{ id: 'lights', name: 'Lights', summary: '4' }],
          selected: null,
          onSelect: () => {},
          liquidGlass: { enabled: true },
        }),
      ),
    );
    expect(dockMarkup).not.toMatch(/id="home-category-dock"[^>]*data-haus-shader=/);
    expect(dockMarkup).toMatch(/aria-hidden="true"[^>]*data-haus-shader="haus\.liquid-glass\.v1"/);
  });
});
