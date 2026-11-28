/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import assert from 'node:assert/strict';
import * as koffi from 'koffi';
import { appKitBridge, type Pointer } from '../../src/platform/appkit.js';
import { macTouchBar } from '@haus/touchbar/desktop';

assert.equal(process.platform, 'darwin');
const bridge = appKitBridge(koffi),
  objc = koffi.load('/usr/lib/libobjc.A.dylib');
const sel = objc.func('void *sel_registerName(const char *)');
const rect = koffi.struct({
  origin: koffi.struct({ x: 'double', y: 'double' }),
  size: koffi.struct({ width: 'double', height: 'double' }),
});
const init = objc.func('objc_msgSend', 'void *', [
  'void *',
  'void *',
  rect,
  'ulong',
  'ulong',
  'bool',
]);
const object = objc.func('objc_msgSend', 'void *', ['void *', 'void *', 'void *']);
bridge.withAutoreleasePool(() => {
  const app = bridge.id(bridge.klass('NSApplication'), 'sharedApplication');
  bridge.integer(app, 'setActivationPolicy:', 2);
  const window: Pointer = init(
    bridge.id(bridge.klass('NSWindow'), 'alloc'),
    sel('initWithContentRect:styleMask:backing:defer:'),
    { origin: { x: 0, y: 0 }, size: { width: 100, height: 100 } },
    1,
    2,
    false,
  );
  assert(window);
  bridge.flag(window, 'setReleasedWhenClosed:', false);
  let active = true;
  const events: { id: string; revision: number }[] = [];
  const bar = macTouchBar(
    (id, revision) => events.push({ id, revision }),
    () => active,
    () => window,
  );
  try {
    bar.update({
      title: 'Fixture',
      revision: 4,
      items: [
        { id: 'home', label: 'Home' },
        { id: 'off', label: 'Off', disabled: true },
      ],
    });
    const native = bridge.id(window, 'touchBar');
    assert(native);
    const identifiers = [...bridge.objects(bridge.id(native, 'defaultItemIdentifiers'))];
    assert.equal(identifiers.length, 2);
    const button = (index: number) =>
      bridge.id(object(native, sel('itemForIdentifier:'), identifiers[index]), 'view');
    bridge.object(button(1), 'performClick:', null);
    assert.equal(events.length, 0);
    bridge.object(button(0), 'performClick:', null);
    assert.deepEqual(events, [{ id: 'home', revision: 4 }]);
    const oldButton = button(0);
    bridge.send(oldButton, 'retain');
    active = false;
    bridge.object(button(0), 'performClick:', null);
    assert.equal(events.length, 1);
    bar.update({ title: 'Fixture', revision: 5, items: [{ id: 'live', label: 'Live' }] });
    active = true;
    bridge.object(oldButton, 'performClick:', null);
    assert.equal(
      events.length,
      1,
      'A replaced bar cannot reinterpret an old button as a new action',
    );
    const nextNative = bridge.id(window, 'touchBar');
    const nextIdentifier = [...bridge.objects(bridge.id(nextNative, 'defaultItemIdentifiers'))][0];
    const nextButton = bridge.id(
      object(nextNative, sel('itemForIdentifier:'), nextIdentifier),
      'view',
    );
    bridge.object(nextButton, 'performClick:', null);
    assert.deepEqual(events.at(-1), { id: 'live', revision: 5 });
    bridge.send(oldButton, 'release');
    bar.update({
      title: 'Door',
      revision: 6,
      items: [{ id: 'confirm', label: 'Confirm unlock', once: true }],
    });
    const confirmation = bridge.id(window, 'touchBar');
    const confirmationId = [
      ...bridge.objects(bridge.id(confirmation, 'defaultItemIdentifiers')),
    ][0];
    const confirmationButton = bridge.id(
      object(confirmation, sel('itemForIdentifier:'), confirmationId),
      'view',
    );
    const count = events.length;
    bridge.object(confirmationButton, 'performClick:', null);
    bridge.object(confirmationButton, 'performClick:', null);
    assert.equal(events.length, count + 1);
    bar.detach();
    assert.equal(bridge.id(window, 'touchBar'), null);
    bar.update({ title: 'Reopened window', revision: 7, items: [{ id: 'home', label: 'Home' }] });
    assert(bridge.id(window, 'touchBar'));
    bar.close();
    bar.detach();
    assert.equal(bridge.id(window, 'touchBar'), null);
  } finally {
    bar.close();
    bridge.send(window, 'close');
    bridge.send(window, 'release');
  }
});
console.log(
  'PASS AppKit Touch Bar items, disabled state, callbacks, focus and release; hidden fixture, no physical actions.',
);
