// @vitest-environment happy-dom
/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/** E03 on the screen: how a rule went the last times, and what a phone without a pointer shows. */

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import type { RunOutcome } from '@haus/core/automation';
import type { ManagementPort, ManagementRequest } from '@haus/core/transport';
import type { Snapshot } from '@haus/ha/types';
import { KgxUiProvider } from '@kgx/ui';
import { ConnectedAutomationsView } from '../src/management/automations.js';

Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);

const state = (entity_id: string, friendly_name: string, id?: string) => ({
  entity_id,
  state: 'on',
  attributes: { friendly_name, ...(id ? { id } : {}) },
  last_changed: '',
  last_updated: '',
});
const RULE = state('automation.arrive', 'Somebody comes', 'arrive');
const home = (config: Partial<Snapshot['config']> = {}): Snapshot => ({
  states: [RULE, state('light.desk', 'Desk'), state('light.attic', 'Attic')],
  areas: [],
  devices: [],
  entities: [],
  services: {},
  user: { id: 'anna', name: 'Anna', is_admin: true, is_owner: true },
  config: { version: 'haus-hub', location_name: 'Home', unit_system: {}, ...config },
  receivedAt: 0,
});
const RUN: RunOutcome = {
  id: 'one',
  source: { kind: 'automation', id: 'arrive' },
  entityId: 'automation.arrive',
  startedAt: new Date().toISOString(),
  durationMs: 420,
  status: 'partial',
  parts: [
    { outcome: 'done', entityId: 'light.desk' },
    { outcome: 'offline', entityId: 'light.attic' },
  ],
};

let root: Root | undefined;
let asked: string[] = [];
let answer: () => readonly RunOutcome[];

async function show(snapshot: Snapshot, hover = false) {
  const page = document.createElement('div');
  document.body.append(page);
  root = createRoot(page);
  asked = [];
  answer = () => [RUN];
  const management: ManagementPort = {
    management: async <T,>({ path }: ManagementRequest) => {
      if (!path.startsWith('haus/runs')) return {} as T;
      asked.push(path);
      return { runs: answer() } as T;
    },
  };
  await act(async () =>
    root?.render(
      <KgxUiProvider
        adaptive={{ input: { available: ['touch'], active: hover ? 'pointer' : 'touch', hover } }}
      >
        <ConnectedAutomationsView
          snapshot={snapshot}
          automations={[RULE]}
          disabled={false}
          management={management}
          onControl={() => undefined}
        />
      </KgxUiProvider>,
    ),
  );
}
const labelled = (label: string) => document.querySelector<HTMLElement>(`[aria-label="${label}"]`);
const press = (target: HTMLElement | null | undefined) =>
  act(async () => {
    if (!target) throw new Error(`Nothing to press in: ${document.body.textContent}`);
    target.click();
  });

afterEach(() => {
  act(() => root?.unmount());
  document.body.replaceChildren();
  vi.useRealTimers();
});

it('shows how a rule went, and which device was not there', async () => {
  await show(home());
  await press(labelled('History of Somebody comes'));
  expect(asked).toEqual(['haus/runs/arrive']);
  const list = document.querySelector('[role=list][aria-label=Runs]');
  expect(list?.textContent).toContain('1 of 2 done · 420 ms · just now');
  expect(list?.textContent).toContain('Attic is offline');
  expect(list?.textContent).not.toContain('Desk');
});

it('shows everything that ran, and asks again while somebody looks', async () => {
  vi.useFakeTimers();
  await show(home());
  await press(document.querySelector<HTMLElement>('#automations-history'));
  expect(asked).toEqual(['haus/runs']);
  answer = () => [];
  await act(async () => void (await vi.advanceTimersByTimeAsync(5_000)));
  expect(document.body.textContent).toContain('Nothing has run since the Hub started.');
  act(() => root?.unmount());
  root = undefined;
  await vi.advanceTimersByTimeAsync(20_000);
  expect(asked).toHaveLength(2);
});

it('says so when the hub does not answer', async () => {
  await show(home());
  answer = () => {
    throw new Error('offline');
  };
  await press(document.querySelector<HTMLElement>('#automations-history'));
  expect(document.querySelector('[role=alert]')?.textContent).toContain('did not answer');
});

it('has no history where the home keeps none', async () => {
  await show(home({ hausConfigRevision: '4' }));
  expect(document.querySelector('#automations-history')).toBeNull();
  expect(labelled('History of Somebody comes')).toBeNull();
});

it('hides what a pointer brings up, and never from a finger', async () => {
  const opacity = () => labelled('History of Somebody comes')?.parentElement?.style.opacity;
  await show(home(), true);
  expect(opacity()).toBe('0');
  act(() => root?.unmount());
  document.body.replaceChildren();
  await show(home());
  expect(opacity()).toBe('1');
});
