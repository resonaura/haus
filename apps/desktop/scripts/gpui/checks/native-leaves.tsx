/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import assert from 'node:assert/strict';
import { createTestRoot, hasNativeTestRenderer } from '@kgx/react/testing';
import { HAUS_CONTENT_HOST } from '@haus/ui/gpui';
import { KgxCode, KgxLink, KgxUiProvider, Stack } from '@kgx/ui';
import { requireGpuiBun } from '../../../src/gpui/bun.js';

requireGpuiBun();
assert(hasNativeTestRenderer, 'GPUIX native test renderer is required for check-native-leaves');

function mount(contentHost: typeof HAUS_CONTENT_HOST) {
  const root = createTestRoot({ width: 480, height: 240 });
  try {
    root.render(
      <KgxUiProvider mode="dark" contentHost={contentHost}>
        <Stack>
          <KgxCode ariaLabel="HomeKit setup code">031-45-154</KgxCode>
          <KgxCode block>{'line one\nline two'}</KgxCode>
          <KgxLink href="https://example.com" onPress={() => undefined}>
            Open docs
          </KgxLink>
        </Stack>
      </KgxUiProvider>,
    );
    root.renderer.flush();
    return root.renderer.getAllText();
  } finally {
    root.unmount();
  }
}

// Setup codes and Markdown render natively instead of leaking DOM CSS strings ("2px") into GPUIX.
const text = mount(HAUS_CONTENT_HOST);
assert(text.includes('031-45-154'), 'Missing native setup code text');
assert(
  text.some((value) => value.includes('line one')),
  'Missing native code block text',
);
assert(text.includes('Open docs'), 'Missing native link text');

// Without native leaves the DOM host emits string lengths and GPUIX must reject them, proving the guard is real.
const { renderCode: _code, renderLink: _link, ...withoutLeaves } = HAUS_CONTENT_HOST;
assert.throws(() => mount(withoutLeaves), /setStyle parse error/);
console.log('GPUIX code and link leaves render natively.');
