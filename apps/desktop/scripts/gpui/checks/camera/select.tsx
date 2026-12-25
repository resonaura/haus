/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import assert from 'node:assert/strict';
import { createElement as h, useState } from 'react';
import { createTestRoot, hasNativeTestRenderer } from '@kgx/react/testing';
import type { CameraTalkbackDestinationConfig } from '@haus/core/media';
import { CameraTalkbackDestinationCard } from '@haus/ui/components';
import { HAUS_CONTENT_HOST } from '@haus/ui/gpui';
import { Button, KgxUiProvider, Popover, Select, Stack } from '@kgx/ui';
import { insets, px } from '@kgx/ir';
import { requireGpuiBun } from '../../../../src/gpui/bun.js';

requireGpuiBun();
assert(hasNativeTestRenderer, 'Native test renderer is required');
const initial: CameraTalkbackDestinationConfig = {
  cameraEntityId: 'camera.fixture',
  mode: 'camera-native',
  targetHubId: 'pi',
  targetDeviceId: 'speaker',
  cameraMicAuthorized: false,
  speakerVolumePct: 37,
};
let observed = initial;
let selected: string[] = [];
function Fixture({ pending = false, revision = 0 }) {
  const [destination, setDestination] = useState(initial);
  const [values, setValues] = useState<string[]>([]);
  const [open, setOpen] = useState(true);
  return h(
    KgxUiProvider,
    { mode: 'dark', contentHost: HAUS_CONTENT_HOST },
    h(
      Stack,
      { style: { layout: { padding: insets(24), width: px(500) } } },
      h(Popover, {
        baseId: 'settings',
        open,
        minWidth: 360,
        maxHeight: 420,
        onOpenChange: setOpen,
        trigger: h(
          Button,
          { id: 'settings-toggle', onPress: () => setOpen(!open) },
          `Settings ${revision}`,
        ),
        children: h(CameraTalkbackDestinationCard, {
          destination,
          pending,
          hubOptions: [
            { value: 'pi', label: 'Pi' },
            { value: 'miku', label: 'Miku' },
          ],
          speakerOptions: [{ value: 'speaker', label: 'Living speaker' }],
          onChange: (next) => {
            observed = next;
            setDestination(next);
          },
        }),
      }),
      h(Select, {
        id: 'many',
        multiple: true,
        values,
        items: [
          { value: 'pi', label: 'Pi' },
          { value: 'miku', label: 'Miku' },
          { value: 'offline', label: 'Offline', disabled: true },
        ],
        onMultiChange: (next) => {
          selected = next;
          setValues(next);
        },
      }),
    ),
  );
}
const root = createTestRoot({ width: 900, height: 700 });
const settle = async (ms = 220) => {
  await new Promise((ready) => setTimeout(ready, ms));
  root.renderer.flush();
};
/** A slow machine gets time to open and to close a popup. */
const until = async (check: () => boolean, message: string) => {
  const deadline = performance.now() + 5000;
  while (!check()) {
    assert(performance.now() < deadline, message);
    await settle(25);
  }
};
const boundsOf = (id: string) => {
  const element = root.renderer.findByTestId(id);
  const bounds = element && root.renderer.getElementBounds(element.id);
  return bounds && bounds.width > 0 && bounds.height > 0 ? bounds : undefined;
};
const click = async (id: string) => {
  await until(() => boundsOf(id) !== undefined, `Missing ${id}`);
  const bounds = boundsOf(id)!;
  root.renderer.nativeSimulateClick(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2, 0);
  await settle();
};
try {
  root.render(h(Fixture));
  await settle();
  const trigger = root.renderer.findByTestId('camera-talkback-mode');
  assert(trigger);
  assert.equal(root.renderer.getElementBounds(trigger.id)?.height, 24);
  await click('camera-talkback-mode');
  assert(
    root.renderer.findByTestId('camera-talkback-mode-popover'),
    'Talkback must open kit popup',
  );
  await click('camera-talkback-mode-opt-haus-hub');
  assert.deepEqual(observed, { ...initial, mode: 'haus-hub' });
  assert(
    root.renderer.findByTestId('settings-popover'),
    'Selecting child must preserve settings popup',
  );
  await until(
    () => !root.renderer.findByTestId('camera-talkback-mode-popover'),
    'Selecting must close the picker',
  );
  await click('camera-talkback-hub-select');
  await click('camera-talkback-hub-select-opt-miku');
  assert.equal(observed.targetHubId, 'miku');
  root.render(h(Fixture, { revision: 1 }));
  await settle();
  assert(root.renderer.findByText('Miku'), 'Parent updates must preserve selection');
  await settle();
  await click('camera-talkback-mode');
  root.render(h(Fixture, { pending: true, revision: 2 }));
  await settle(420);
  assert(
    !root.renderer.findByTestId('camera-talkback-mode-popover'),
    'Pending state must dismiss picker',
  );
  const before = observed;
  await click('camera-talkback-mode');
  assert.equal(observed, before);
  assert(!root.renderer.findByTestId('camera-talkback-mode-popover'));
  root.render(h(Fixture, { revision: 3 }));
  await settle();
  await click('settings-toggle');
  await settle();
  await click('many');
  await click('many-opt-pi');
  await click('many-opt-miku');
  await click('many-opt-offline');
  assert.deepEqual(selected, ['pi', 'miku']);
  assert(root.renderer.findByTestId('many-popover'), 'Multiple selection must remain open');
  await click('many-opt-pi');
  assert.deepEqual(selected, ['miku']);
  for (let revision = 4; revision < 14; revision++) {
    root.render(h(Fixture, { revision }));
    await settle(25);
    assert(root.renderer.findByTestId('many-popover'), 'Parent updates must preserve open picker');
  }
  await click('many');
  await settle(420);
  await click('many');
  assert(root.renderer.findByTestId('many-popover'), 'Picker must reopen after repeated updates');
  console.log(
    'PASS native camera kit Select: nested popup, routing, pending, multi-select, rerenders, reopen',
  );
} finally {
  root.unmount();
}
