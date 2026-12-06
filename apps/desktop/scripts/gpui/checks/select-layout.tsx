/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import assert from 'node:assert/strict';
import { createElement, useState } from 'react';
import { createTestRoot, hasNativeTestRenderer } from '@gpuix/react/testing';
import { insets, pct, px } from '@haus/ui/ir';
import { GPUIX_CONTENT_HOST } from '@haus/ui/gpui';
import { HausSelect, HausUiProvider, Row, SelectInput, Stack, Text } from '@haus/ui/primitives';
import { requireGpuiBun } from '../../../src/gpui/bun.js';

requireGpuiBun();
assert(hasNativeTestRenderer, 'GPUIX native test renderer is required');

async function main(): Promise<void> {
  function Harness() {
    const [stackVal, setStackVal] = useState('any');
    const [rowVal, setRowVal] = useState('clear');
    const [rawVal, setRawVal] = useState('bedroom');
    return createElement(
      HausUiProvider,
      { mode: 'dark', contentHost: GPUIX_CONTENT_HOST },
      createElement(
        Stack,
        { gapPx: 14, style: { layout: { width: px(320), padding: insets(16) } } },
        createElement(HausSelect, {
          id: 'stack-select',
          'aria-label': 'Stack select',
          value: stackVal,
          options: [
            { value: 'any', label: 'Any receiver' },
            { value: 'foxyir', label: 'foxyir Living Room' },
          ],
          onChange: setStackVal,
        }),
        createElement(
          Row,
          { justify: 'between', style: { layout: { width: pct(100) } } },
          createElement(Text, { size: 13 }, 'Material profile'),
          createElement(HausSelect, {
            id: 'row-select',
            'aria-label': 'Row select',
            value: rowVal,
            options: [
              { value: 'clear', label: 'Clear' },
              { value: 'frosted', label: 'Frosted' },
            ],
            onChange: setRowVal,
          }),
        ),
        createElement(SelectInput, {
          id: 'raw-select',
          ariaLabel: 'Raw select',
          value: rawVal,
          options: [
            { value: 'bedroom', label: 'Bedroom' },
            { value: 'living', label: 'Living Room' },
          ],
          onChange: setRawVal,
        }),
      ),
    );
  }

  const root = createTestRoot({ width: 500, height: 400 });
  try {
    await root.render(createElement(Harness));
    await new Promise((r) => setTimeout(r, 120));
    root.renderer.flush();

    for (const id of ['stack-select', 'row-select', 'raw-select']) {
      const el = root.renderer.findByTestId(id);
      assert(el, `Missing ${id}`);
      const bounds = root.renderer.getElementBounds(el.id);
      assert(
        bounds && bounds.width >= 60 && bounds.height >= 28 && bounds.height <= 48,
        `Collapsed or stretched ${id} bounds: ${JSON.stringify(bounds)}`,
      );
    }

    const rowEl = root.renderer.findByTestId('row-select');
    assert(rowEl, 'Missing row-select');
    const rowBounds = root.renderer.getElementBounds(rowEl.id);
    assert(
      rowBounds && rowBounds.width < 180,
      `Row select should size to content instead of filling full row (${rowBounds?.width}px)`,
    );

    const stackEl = root.renderer.findByTestId('stack-select');
    assert(stackEl, 'Missing stack-select');
    const stackBounds = root.renderer.getElementBounds(stackEl.id);
    assert(
      stackBounds && stackBounds.width >= 260,
      `Stack select should stretch to container width (${stackBounds?.width}px)`,
    );

    // Open stack-select dropdown and select second option.
    root.renderer.nativeSimulateClick(
      stackBounds.x + stackBounds.width / 2,
      stackBounds.y + stackBounds.height / 2,
      0,
    );
    await new Promise((r) => setTimeout(r, 80));
    root.renderer.flush();
    const item = root.renderer.findByText('foxyir Living Room');
    assert(item, 'Expected dropdown option "foxyir Living Room" to open');
    const itemBounds = root.renderer.getElementBounds(item.id);
    assert(
      itemBounds && itemBounds.width > 0 && itemBounds.height > 0,
      'Missing dropdown option bounds',
    );
    root.renderer.nativeSimulateClick(
      itemBounds.x + itemBounds.width / 2,
      itemBounds.y + itemBounds.height / 2,
      0,
    );
    await new Promise((r) => setTimeout(r, 80));
    root.renderer.flush();
    assert(root.renderer.findByText('foxyir Living Room'), 'Expected selected value label');
    console.log('PASS GPUIX Select layout & interaction:', {
      stackBounds,
      rowBounds,
    });
  } finally {
    root.unmount();
  }
}

await main();
