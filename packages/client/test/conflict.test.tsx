// @vitest-environment happy-dom
/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/** E02 on the screen: what a person sees when somebody else was faster, and what is written then. */

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { EditableConfig, ManagementPort, ManagementRequest } from '@haus/core/transport';
import { UnifiedConfigEditorModal } from '@haus/ui/components';
import { KgxUiProvider } from '@kgx/ui';

Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);

const opened: EditableConfig = { name: 'Evening', entities: { 'light.sofa': 'on' } };
let now: EditableConfig | undefined;
let writes: ManagementRequest[];
let container: HTMLDivElement;
let root: Root;
const closed = vi.fn();
const revision = () => JSON.stringify(now);
const port: ManagementPort = {
  management: async <T,>(input: ManagementRequest) => {
    if (input.method === 'GET') {
      if (!now) throw new Error('Scene configuration was not found on this Hub.');
      return { ...now, _hausConfigRevision: revision() } as T;
    }
    if (input.baseRevision && input.baseRevision !== revision())
      throw new Error('config_revision_conflict');
    writes.push(input);
    now = input.method === 'DELETE' ? undefined : (input.data as EditableConfig);
    return {} as T;
  },
};

const settle = () => act(async () => void (await new Promise((done) => setTimeout(done, 0))));
const button = (label: string) =>
  [...document.querySelectorAll<HTMLElement>('button')].find(
    ({ textContent }) => textContent === label,
  );
const press = async (label: string) => {
  const target = button(label);
  if (!target) throw new Error(`No button "${label}" in: ${document.body.textContent}`);
  act(() => target.click());
  await settle();
};
const question = () =>
  [...document.querySelectorAll('[role="alert"]')].map(({ textContent }) => textContent).join();
const rename = async (name: string) => {
  const field = document.querySelector<HTMLInputElement>('#config-editor-name');
  if (!field) throw new Error('No name field');
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field, name);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await settle();
};

beforeEach(async () => {
  now = opened;
  writes = [];
  closed.mockClear();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  act(() =>
    root.render(
      <KgxUiProvider>
        <UnifiedConfigEditorModal
          kind="scene"
          entity={{ entityId: 'scene.evening', configId: 'evening', friendlyName: 'Evening' }}
          demo={false}
          management={port}
          devices={[]}
          entityOptions={[]}
          serviceOptions={[]}
          onClose={closed}
          onSaved={() => undefined}
        />
      </KgxUiProvider>,
    ),
  );
  await settle();
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

it('saves without a question when nobody else was there', async () => {
  await rename('Night');
  await press('Save scene');
  expect(now).toEqual({ ...opened, name: 'Night' });
  expect(closed).toHaveBeenCalledOnce();
});

it('tells what somebody changed, and keeps both when they do not touch', async () => {
  await rename('Night');
  now = { ...opened, icon: 'mdi:sofa' };
  await press('Save scene');
  expect(question()).toContain('Someone changed the icon of this scene');
  expect(writes).toEqual([]);
  await press('Save both');
  expect(now).toEqual({ ...opened, name: 'Night', icon: 'mdi:sofa' });
  expect(closed).toHaveBeenCalledOnce();
});

it('lets a person choose when both changed the same thing', async () => {
  await rename('Mine');
  now = { ...opened, name: 'Theirs' };
  await press('Save scene');
  expect(question()).toContain('You both changed the name');
  await press('Use theirs');
  expect(document.querySelector<HTMLInputElement>('#config-editor-name')?.value).toBe('Theirs');
  expect(writes).toEqual([]);
  await rename('Mine after all');
  await press('Save scene');
  expect(now).toEqual({ ...opened, name: 'Mine after all' });
});

it('does not write over a third change that came while the question was open', async () => {
  await rename('Mine');
  now = { ...opened, name: 'Theirs' };
  await press('Save scene');
  now = { ...now, icon: 'mdi:home' };
  await press('Replace with mine');
  expect(question()).toContain('icon');
  expect(writes).toEqual([]);
});

it('says that it was removed, and saves it only as a new one', async () => {
  await rename('Night');
  now = undefined;
  await press('Save scene');
  expect(question()).toContain('Someone removed this scene');
  await press('Save as a new scene');
  expect(writes).toHaveLength(1);
  expect(writes[0].path).not.toContain('evening');
  expect(now).toEqual({ ...opened, name: 'Night' });
});
