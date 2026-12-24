/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/** KGX 0.1.0-alpha.4: a SegmentedControl remounts its segments and stops hearing presses. */
import { setTimeout as delay } from 'node:timers/promises';
import { createElement, useState } from 'react';
import { px } from '@kgx/ir';
import { createTestRoot } from '@kgx/react/testing';
import { Box, KgxUiProvider, SegmentedControl } from '@kgx/ui';
import { HAUS_CONTENT_HOST } from '@haus/ui/gpui';

const labels = 'Now Playing|Speakers & TV|Multiroom & Surround|Bluetooth|Intercom|Hub Receivers';
const items = labels
  .split('|')
  .map((label, index) => ({ label, value: String(index), testId: `segment-${index}` }));
let selected = '0';

function Tabs() {
  const [value, setValue] = useState(selected);
  selected = value;
  return createElement(
    KgxUiProvider,
    { mode: 'dark', contentHost: HAUS_CONTENT_HOST },
    createElement(
      Box,
      { style: { layout: { display: 'flex', width: px(1100) } } },
      createElement(SegmentedControl, { size: 'md', value, onChange: setValue, items }),
    ),
  );
}

const { renderer, render } = createTestRoot({ width: 1100, height: 200 });
render(createElement(Tabs));
await delay(400);
renderer.flush();
let lost = 0;
for (const { label, value, testId } of [...items.slice(1), ...items.slice(0, 1)]) {
  const element = renderer.findByTestId(testId);
  const bounds = element && renderer.getElementBounds(element.id);
  if (!element || !bounds) throw new Error(`Missing ${testId}`);
  renderer.nativeSimulateClick(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2, 0);
  await delay(400);
  renderer.flush();
  const heard = selected === value;
  const kept = renderer.findByTestId(testId)?.id === element.id;
  if (!heard) lost += 1;
  console.log(`${label}: ${heard ? 'selected' : 'press lost'}${kept ? '' : ', remounted'}`);
}
console.log(`${lost} of ${items.length} presses lost, expected 0`);
process.exit(lost ? 1 : 0);
