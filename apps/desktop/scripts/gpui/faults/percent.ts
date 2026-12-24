/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/** KGX 0.1.0-alpha.4: a scrolling Box applies a percentage `maxHeight` twice. */
import { createElement } from 'react';
import { pct, px } from '@kgx/ir';
import { createTestRoot } from '@kgx/react/testing';
import { Box, KgxUiProvider } from '@kgx/ui';
import { HAUS_CONTENT_HOST } from '@haus/ui/gpui';

const { renderer, render } = createTestRoot({ width: 400, height: 500 });
const box = (testId: string, overflowY: 'scroll' | 'hidden', maxHeight = pct(50)) =>
  createElement(
    Box,
    { style: { layout: { width: px(100), height: px(500), direction: 'column' } } },
    createElement(
      Box,
      { id: testId, style: { layout: { maxHeight, overflowY, width: px(100) } } },
      createElement(Box, { style: { layout: { height: px(900), flexShrink: 0 } } }),
    ),
  );
render(
  createElement(
    KgxUiProvider,
    { mode: 'dark', contentHost: HAUS_CONTENT_HOST },
    createElement(
      Box,
      { style: { layout: { display: 'flex', direction: 'row' } } },
      box('scroll', 'scroll'),
      box('hidden', 'hidden'),
      box('pixels', 'scroll', px(250)),
    ),
  ),
);
renderer.flush();
const height = (testId: string) => {
  const element = renderer.findByTestId(testId);
  return element ? renderer.getElementBounds(element.id)?.height : undefined;
};
console.log(`50% of 500, hidden: ${height('hidden')}, expected 250`);
console.log(`250 px, scrolling: ${height('pixels')}, expected 250`);
console.log(`50% of 500, scrolling: ${height('scroll')}, expected 250`);
process.exit(height('scroll') === 250 ? 0 : 1);
