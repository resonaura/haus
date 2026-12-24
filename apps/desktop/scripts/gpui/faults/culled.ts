/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/**
 * KGX 0.1.0-alpha.4: an element far outside of a scroll view loses its bounds once the engine leaves
 * it out of a frame, so nothing can scroll to it any more. Until then a scroll still works.
 */
import { createElement } from 'react';
import { createTestRoot } from '@kgx/react/testing';

const { renderer, render } = createTestRoot({ width: 400, height: 100 });
const row = (chosen: number) =>
  createElement(
    'div',
    { style: { display: 'flex', flexDirection: 'row', width: 400, overflowX: 'scroll' } },
    ...Array.from({ length: 12 }, (_, index) =>
      createElement('div', {
        key: index,
        testId: `place-${index}`,
        style: {
          width: 140,
          height: 50,
          flexShrink: 0,
          backgroundColor: index === chosen ? '#ffffff' : '#808080',
        },
      }),
    ),
  );
const last = () => {
  const element = renderer.findByTestId('place-11');
  return element && renderer.getElementBounds(element.id);
};
render(row(0));
renderer.flush();
const first = last();
for (const chosen of [1, 2, 3]) {
  render(row(chosen));
  renderer.flush();
}
const later = last();
console.log(`In the first frame: x ${first?.x}, expected 1540`);
console.log(`Some frames later: x ${later?.x}, expected 1540`);
process.exit(later ? 0 : 1);
