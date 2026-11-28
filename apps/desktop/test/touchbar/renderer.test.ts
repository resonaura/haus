/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { expect, it } from 'vitest';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createTouchBarPanel } from '@haus/touchbar/linux';

it('preserves the compositor fallback when Haus has no active context', () => {
  const Panel = createTouchBarPanel(
    React,
    { Box: 'div', Button: 'button', Text: 'span' },
    '/unused-test-socket',
  );
  const fallback = React.createElement('span', null, 'System controls');
  expect(renderToStaticMarkup(React.createElement(Panel, { fallback }))).toBe(
    '<span>System controls</span>',
  );
});
