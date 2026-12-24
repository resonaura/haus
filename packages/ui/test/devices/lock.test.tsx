// @vitest-environment happy-dom
/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { act, useLayoutEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it } from 'vitest';
import { TouchBarController } from '@kgx/touchbar';
import { TouchBarProvider } from '@kgx/touchbar/react';
import { KgxUiProvider } from '@kgx/ui';
import { LockModalPanel } from '../../src/components/index.js';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const has = (id: string) => document.getElementById(id) !== null;

it('keeps a press made the moment the panel shows, and forgets it when access is lost', async () => {
  const bar = new TouchBarController();
  let access: ((allowed: boolean) => void) | undefined;
  function Panel() {
    const [allowed, setAllowed] = useState(true);
    access = setAllowed;
    // A layout effect of the parent runs when the panel is on the screen and before its effects.
    useLayoutEffect(() => {
      if (allowed) bar.dispatch('lock', bar.getSnapshot().revision);
    }, [allowed]);
    return (
      <LockModalPanel
        idPrefix="door"
        deviceName="Door"
        locked
        canToggle={allowed}
        disabled={false}
        onConfirmAction={() => undefined}
      />
    );
  }
  const root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () =>
    root.render(
      <KgxUiProvider mode="dark">
        <TouchBarProvider port={bar}>
          <Panel />
        </TouchBarProvider>
      </KgxUiProvider>,
    ),
  );
  expect(has('door-lock-confirm')).toBe(true);

  await act(async () => access?.(false));
  expect(has('door-lock-confirm')).toBe(false);
  expect(bar.getSnapshot().items.map((item) => item.id)).toEqual(['lock']);

  await act(async () => access?.(true));
  expect(has('door-lock-confirm')).toBe(true);
  await act(async () => root.unmount());
  bar.close();
});
