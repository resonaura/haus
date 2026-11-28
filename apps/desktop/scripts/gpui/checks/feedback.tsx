/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { useState } from 'react';
import { App, InProcessBackend, liveRendererAsTest } from '@gpuix/react/automation';
import { LockModalPanel } from '@haus/ui/components';
import { HausUiProvider } from '@haus/ui/primitives';
import { GPUIX_CONTENT_HOST } from '@haus/ui/gpui';
import { TouchBarController } from '@haus/touchbar';
import { TouchBarProvider } from '@haus/touchbar/react';
import { GpuiWindow } from '../../../src/gpui/window.js';

const bar = new TouchBarController(),
  commands: string[] = [];
const window = new GpuiWindow(
  { title: 'Haus · Feedback fixture', width: 600, height: 620 },
  () => undefined,
);
let access: ((allowed: boolean) => void) | undefined;
function Fixture() {
  const [allowed, setAllowed] = useState(true),
    [locked, setLocked] = useState(true);
  access = setAllowed;
  return (
    <LockModalPanel
      idPrefix="feedback"
      deviceName="Fixture door"
      locked={locked}
      canToggle={allowed}
      disabled={false}
      onConfirmAction={(intent) => {
        commands.push(intent);
        setLocked(intent === 'lock');
      }}
    />
  );
}
window.mount(
  <HausUiProvider mode="dark" contentHost={GPUIX_CONTENT_HOST}>
    <TouchBarProvider port={bar}>
      <Fixture />
    </TouchBarProvider>
  </HausUiProvider>,
  async () => bar.close(),
);
async function until(check: () => boolean) {
  const end = performance.now() + 3000;
  while (!check()) {
    assert(performance.now() < end, 'Feedback fixture did not settle');
    await delay(16);
  }
}
try {
  const app = new App(new InProcessBackend(liveRendererAsTest(window.renderer)));
  await app.getByTestId('feedback-lock-action').waitFor({ timeoutMs: 3000 });
  assert(bar.dispatch('lock', bar.getSnapshot().revision));
  await app.getByTestId('feedback-lock-confirm').waitFor({ timeoutMs: 3000 });
  assert.deepEqual(commands, []);
  assert(bar.dispatch('cancel', bar.getSnapshot().revision));
  await until(() => bar.getSnapshot().items.some((item) => item.id === 'lock'));
  assert(bar.dispatch('lock', bar.getSnapshot().revision));
  await until(() => bar.getSnapshot().items.some((item) => item.id === 'confirm'));
  const pending = bar.getSnapshot().revision;
  assert(access);
  access(false);
  await until(() => bar.getSnapshot().items.some((item) => item.id === 'lock' && item.disabled));
  assert(!bar.dispatch('confirm', pending));
  assert.deepEqual(commands, []);
  access(true);
  await until(() => bar.getSnapshot().items.some((item) => item.id === 'lock' && !item.disabled));
  assert(bar.dispatch('lock', bar.getSnapshot().revision));
  await app.getByTestId('feedback-lock-confirm').waitFor({ timeoutMs: 3000 });
  const revision = bar.getSnapshot().revision;
  assert(bar.dispatch('confirm', revision));
  assert(!bar.dispatch('confirm', revision));
  await until(() => bar.getSnapshot().items.some((item) => item.label === 'Lock…'));
  assert.deepEqual(commands, ['unlock']);
  console.log(
    'PASS native shared lock/Touch Bar confirmation, cancel, capability revocation and duplicate delivery; simulated commands only.',
  );
} finally {
  await window.close();
}
process.exit(0);
