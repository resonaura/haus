// @vitest-environment happy-dom
/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { homeLabel, HomesPanel, HomeSwitcher, type DeviceHome } from '@haus/ui/components';
import { KgxUiProvider } from '@kgx/ui';

Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);

const home = (id: string, name: string, open = false): DeviceHome => ({
  id,
  name,
  open,
  kind: 'haus-hub',
  url: `http://${id}.test`,
});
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
const show = (node: React.ReactNode) =>
  act(() => root.render(<KgxUiProvider>{node}</KgxUiProvider>));
const button = (label: string) =>
  [...container.querySelectorAll('button')].find(
    (item) => item.getAttribute('aria-label') === label || item.textContent === label,
  );
const press = (label: string) => act(() => button(label)?.click());

it('goes to another home at once, and leaves one only after a second answer', () => {
  const onOpen = vi.fn();
  const onForget = vi.fn();
  const homes = [home('elm', 'Elm Street', true), home('lake', 'Lake House')];
  show(<HomesPanel homes={homes} onOpen={onOpen} onForget={onForget} />);
  expect(button('Open Elm Street')).toBeUndefined();
  press('Open Lake House');
  expect(onOpen).toHaveBeenCalledWith('lake');

  // A second tap at the same place stays in the home.
  act(() => button('Leave Lake House')?.focus());
  press('Leave Lake House');
  expect(document.activeElement?.getAttribute('aria-label')).toBe('Stay in Lake House');
  press('Stay in Lake House');
  expect(onForget).not.toHaveBeenCalled();
  press('Leave Lake House');
  press('Sign out of Lake House on this device');
  expect(onForget).toHaveBeenCalledWith('lake');
});

it('offers a switch only where there is a choice', () => {
  show(<HomeSwitcher homes={[home('elm', 'Elm Street', true)]} onOpen={() => undefined} />);
  expect(container.querySelector('#home-switcher')).toBeNull();
  const twins = [home('elm', 'Home', true), home('lake', 'Home')];
  show(<HomeSwitcher homes={twins} onOpen={() => undefined} />);
  expect(container.querySelector('#home-switcher')).not.toBeNull();
  expect(homeLabel(twins[1]!, twins)).toBe('Home · lake.test');
});
