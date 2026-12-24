/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/** KGX 0.1.0-alpha.4: `aspectRatio` with `minHeight` overrides an explicit width. */
import { createElement } from 'react';
import { createTestRoot } from '@kgx/react/testing';

const { renderer, render } = createTestRoot({ width: 400, height: 300 });
const box = (testId: string, minHeight?: number) =>
  createElement(
    'div',
    { style: { display: 'flex', flexDirection: 'column', width: 167 } },
    createElement('div', { testId, style: { width: '100%', aspectRatio: 16 / 9, minHeight } }),
  );
render(createElement('div', null, box('free'), box('least', 124)));
renderer.flush();
const size = (testId: string) => {
  const element = renderer.findByTestId(testId);
  return element && renderer.getElementBounds(element.id);
};
const free = size('free');
const least = size('least');
console.log(`Without minHeight: ${free?.width} × ${free?.height}, expected 167 × 93.9`);
console.log(`With minHeight 124: ${least?.width} × ${least?.height}, expected 167 × 124`);
process.exit(least && Math.abs(least.width - 167) <= 0.5 ? 0 : 1);
