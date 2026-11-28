/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { expect, it } from 'vitest';
import { TouchBarController, parseTouchBarModel } from '../src/index.js';

it('restores navigation after a modal, denies stale/disabled/background actions and does not replay them', () => {
  let active = true;
  const actions: string[] = [];
  const port = new TouchBarController(() => active);
  const home = port.mount({ title: 'Home', items: [{ id: 'home', label: 'Home' }] }, (id) =>
    actions.push(id),
  );
  const old = port.getSnapshot().revision;
  const modal = port.mount(
    {
      title: 'Camera',
      items: [
        { id: 'live', label: 'Live' },
        { id: 'play', label: 'Play', disabled: true },
      ],
    },
    (id) => actions.push(id),
    30,
  );
  expect(port.dispatch('home', old)).toBe(false);
  expect(port.dispatch('play', port.getSnapshot().revision)).toBe(false);
  active = false;
  expect(port.dispatch('live', port.getSnapshot().revision)).toBe(false);
  active = true;
  expect(port.dispatch('live', port.getSnapshot().revision)).toBe(true);
  expect(actions).toEqual(['live']);
  modal();
  expect(port.getSnapshot().title).toBe('Home');
  expect(port.dispatch('home', port.getSnapshot().revision)).toBe(true);
  home();
  expect(port.getSnapshot().items).toEqual([]);
  port.close();
});
it('bounds untrusted IPC models and rejects duplicate or malformed action identifiers', () => {
  for (const value of [
    null,
    {
      title: 'Home',
      items: [
        { id: 'a', label: 'One' },
        { id: 'a', label: 'Two' },
      ],
    },
    { title: 'Home', items: [{ id: '../a', label: 'One' }] },
    { title: 'Home', items: [{ id: 'a', label: 'One', disabled: 'no' }] },
    { title: 'Home', items: Array(9).fill({ id: 'a', label: 'One' }) },
  ])
    expect(() => parseTouchBarModel(value)).toThrow();
});

it('does not apply a button from an earlier device context to a different device with the same labels', () => {
  const port = new TouchBarController(),
    actions: string[] = [];
  const first = port.mount(
    { title: 'Device', context: 'one', items: [{ id: 'power', label: 'Turn on' }] },
    () => actions.push('one'),
    20,
  );
  const old = port.getSnapshot().revision;
  const second = port.mount(
    { title: 'Device', context: 'two', items: [{ id: 'power', label: 'Turn on' }] },
    () => actions.push('two'),
    20,
  );
  expect(port.getSnapshot().context).toBe('two');
  expect(port.dispatch('power', old)).toBe(false);
  expect(port.dispatch('power', port.getSnapshot().revision)).toBe(true);
  expect(actions).toEqual(['two']);
  second();
  first();
  port.close();
  expect(() =>
    parseTouchBarModel({ title: 'Device', context: 'x'.repeat(513), items: [] }),
  ).toThrow('context');
});

it('consumes a confirmation once per published model even if duplicate deliveries arrive before React commits', () => {
  const port = new TouchBarController();
  let commands = 0;
  const close = port.mount(
    { title: 'Door', items: [{ id: 'confirm', label: 'Confirm unlock', once: true }] },
    () => commands++,
  );
  const revision = port.getSnapshot().revision;
  expect(port.dispatch('confirm', revision)).toBe(true);
  expect(port.dispatch('confirm', revision)).toBe(false);
  expect(commands).toBe(1);
  close();
  port.close();
});
