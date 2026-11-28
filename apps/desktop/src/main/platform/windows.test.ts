/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { EventEmitter } from 'node:events';
import { expect, it, vi } from 'vitest';
import { watchMainWindow } from './windows.js';

it('binds windows created after IPC setup, ignores secondary windows and follows main-window recreation', () => {
  const source = new EventEmitter();
  let owner: EventEmitter | null = null;
  const hooks = { focus: vi.fn(), blur: vi.fn(), closed: vi.fn() };
  watchMainWindow(source, () => owner, hooks);
  const first = new EventEmitter(),
    secondary = new EventEmitter();
  source.emit('browser-window-created', {}, first);
  owner = first;
  first.emit('focus');
  first.emit('blur');
  source.emit('browser-window-created', {}, secondary);
  secondary.emit('focus');
  secondary.emit('blur');
  secondary.emit('closed');
  expect(hooks.focus).toHaveBeenCalledOnce();
  expect(hooks.blur).toHaveBeenCalledOnce();
  expect(hooks.closed).not.toHaveBeenCalled();
  owner = null;
  first.emit('closed');
  expect(hooks.closed).toHaveBeenCalledOnce();
  const next = new EventEmitter();
  source.emit('browser-window-created', {}, next);
  owner = next;
  next.emit('focus');
  first.emit('focus');
  expect(hooks.focus).toHaveBeenCalledTimes(2);
  next.emit('closed');
  expect(hooks.closed).toHaveBeenCalledTimes(2);
});
it('also binds an already-created main window once', () => {
  const source = new EventEmitter(),
    owner = new EventEmitter(),
    focus = vi.fn();
  watchMainWindow(source, () => owner, { focus, blur: () => undefined, closed: () => undefined });
  source.emit('browser-window-created', {}, owner);
  owner.emit('focus');
  expect(focus).toHaveBeenCalledOnce();
});
