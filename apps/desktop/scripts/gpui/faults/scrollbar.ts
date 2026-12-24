/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/**
 * KGX 0.1.0-alpha.4: a scrolling Box always listens to `scrollChange` and moves its bar through
 * React. The engine replays no layer that holds such a listener, wheel steps cost React batches,
 * and many steps in one turn exceed React's update depth.
 */
import { setTimeout as delay } from 'node:timers/promises';
import { createElement } from 'react';
import { px } from '@kgx/ir';
import { createTestRoot } from '@kgx/react/testing';
import { Box, KgxUiProvider, Text } from '@kgx/ui';
import { HAUS_CONTENT_HOST } from '@haus/ui/gpui';

async function page(overflowY: 'hidden' | 'scroll') {
  const root = createTestRoot({ width: 400, height: 300 });
  const lines = Array.from({ length: 200 }, (_, index) =>
    createElement(Text, { key: index }, `${index}`),
  );
  const layout = { width: px(300), height: px(200), overflowY };
  root.renderer.setIncrementalRendering(true);
  root.render(
    createElement(
      KgxUiProvider,
      { mode: 'dark', contentHost: HAUS_CONTENT_HOST },
      createElement(Box, { style: { layout } }, ...lines),
    ),
  );
  await delay(300);
  for (let frame = 0; frame < 3; frame += 1) root.renderer.flush();
  root.renderer.resetPerfMetrics();
  root.renderer.flush();
  const { builtElements, replayedElements } = root.renderer.getPerfMetrics();
  console.log(
    `An unchanged ${overflowY} page: ${builtElements} built, ${replayedElements} replayed`,
  );
  return { ...root, builtElements };
}

const still = await page('hidden');
still.unmount();
const { renderer, builtElements } = await page('scroll');
renderer.resetPerfMetrics();
for (let step = 0; step < 12; step += 1) {
  renderer.dispatchScrollWheel(100, 100, 0, -8);
  await delay(5);
}
const { applyBatchCount } = renderer.getPerfMetrics();
console.log(`12 wheel steps: ${applyBatchCount} React batches, expected 0`);
let error: unknown;
try {
  for (let step = 0; step < 80; step += 1) renderer.dispatchScrollWheel(100, 100, 0, -8);
} catch (thrown) {
  error = thrown;
}
console.log(`80 wheel steps in one turn: ${error ? String(error).slice(0, 38) : 'no error'}`);
process.exit(builtElements > still.builtElements || applyBatchCount || error ? 1 : 0);
