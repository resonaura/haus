// @vitest-environment happy-dom
/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AssistHelperState, AssistHelpersPort, AssistStatus } from '@haus/core/assist';
import { HelpersPanel } from '@haus/ui/components';
import { KgxUiProvider } from '@kgx/ui';
import { AssistHelper, type AssistHelperOptions } from '../src/assist/index.js';

Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});
const show = (port: AssistHelpersPort) =>
  act(() =>
    root.render(
      <KgxUiProvider>
        <HelpersPanel port={port} />
      </KgxUiProvider>,
    ),
  );
const control = (label: string) =>
  [...container.querySelectorAll<HTMLElement>('button, [role="switch"]')].find(
    (item) => item.getAttribute('aria-label') === label || item.textContent === label,
  );

const status: AssistStatus = {
  allowed: true,
  manage: true,
  tasks: ['discovery.lan'],
  helpers: [
    {
      clientId: 'tablet',
      name: 'Kitchen tablet',
      surface: 'tablet',
      tasks: ['discovery.lan'],
      expiresAt: 0,
      working: false,
      done: 3,
    },
  ],
  stopped: 0,
  recent: [
    { at: 0, task: 'discovery.lan', outcome: 'done', helper: 'Kitchen tablet', ms: 900, count: 2 },
  ],
};
function port(state: Partial<AssistHelperState>) {
  const snapshot: AssistHelperState = {
    supported: true,
    able: true,
    enabled: true,
    doing: 'waiting',
    status,
    ...state,
  };
  const action = () => vi.fn(async () => undefined);
  return {
    subscribe: () => () => undefined,
    getSnapshot: () => snapshot,
    refresh: action(),
    setEnabled: action(),
    setAllowed: action(),
    remove: action(),
  };
}

it('shows who helps, what they did, and lets an administrator stop one', async () => {
  const shown = port({});
  show(shown);
  expect(shown.refresh).toHaveBeenCalledOnce();
  expect(container.textContent).toContain('Ready to help while Haus is open.');
  expect(container.textContent).toContain('Kitchen tablet');
  expect(container.textContent).toContain('helped 3 times');
  expect(container.textContent).toContain('Kitchen tablet looked for devices and found 2');
  await act(async () => control('Stop Kitchen tablet from helping')?.click());
  expect(shown.remove).toHaveBeenCalledWith('tablet');
  await act(async () => control('Help with this device')?.click());
  expect(shown.setEnabled).toHaveBeenCalledWith(false);
});

it('gives a member the choice about this device only', () => {
  show(port({ status: { ...status, manage: false }, paused: 'power_low', doing: 'nothing' }));
  expect(control('Let devices help this hub')).toBeUndefined();
  expect(control('Stop Kitchen tablet from helping')).toBeUndefined();
  expect(control('Help with this device')).toBeDefined();
  expect(container.textContent).toContain('the battery is low');
});

it('shows nothing where there is nothing to decide', () => {
  show(port({ supported: false }));
  expect(container.textContent).toBe('');
  // A member in a browser: it cannot listen, and may not say who does.
  show(port({ able: false, status: { ...status, manage: false } }));
  expect(container.textContent).toBe('');
});

it('says when the hub did not answer', async () => {
  const shown = port({});
  shown.setAllowed.mockRejectedValueOnce(new Error('offline'));
  show(shown);
  await act(async () => control('Let devices help this hub')?.click());
  expect(container.querySelector('[role="alert"]')?.textContent).toContain('did not answer');
});

it('leaves a hub alone that has nothing to give away', async () => {
  const api = vi.fn<AssistHelperOptions['api']>(async () => {
    throw Object.assign(new Error('HTTP 404'), { status: 404 });
  });
  const helper = new AssistHelper({
    api,
    device: {
      surface: 'phone',
      conditions: () => ({ network: 'lan', charging: true, saver: false }),
      listen: async () => ({ sightings: [], covered: [] }),
    },
    consent: { read: async () => true, write: async () => undefined },
  });
  helper.setActive(true);
  await vi.waitFor(() => expect(helper.getSnapshot().supported).toBe(false));
  helper.receive('assist');
  expect(api).toHaveBeenCalledOnce();
  helper.dispose();
});
