/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/**
 * E04 as far as the lamp: a phone dims a real lamp through a real Hub while the lamp goes on
 * reporting, loses the network in the middle, and comes back. What a finger does on the screen is in
 * `packages/client/test/gesture.test.tsx`.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MobileHome } from '../../../mobile/src/home/contract.js';
import { TestHub } from './support/hub.js';
import { Lamp } from './support/lamp.js';
import { Phone } from './support/phone.js';

const level = (percent: number) => Math.round((percent / 100) * 255);

describe('dimming a lamp that talks', () => {
  const phone = new Phone();
  let hub: TestHub;
  let lamp: Lamp;
  let home: MobileHome;
  const light = () =>
    home.home
      .getSnapshot()
      .snapshot?.states.find(({ attributes }) => attributes.friendly_name === 'Desk lamp');
  const shown = () => Number(light()?.attributes.brightness);
  const dim = (percent: number) =>
    home.home.controlDevice(light()?.entity_id ?? '', 'brightness', percent);
  const last = () => home.home.commands.getSnapshot().at(-1)?.phase;

  beforeAll(async () => {
    hub = await TestHub.open();
    lamp = await Lamp.plugIn(hub.broker, { dims: true });
    ({ home } = await hub.letIn(undefined, phone));
  }, 60_000);

  afterAll(async () => {
    await lamp?.unplug();
    await hub?.close();
  }, 60_000);

  beforeEach(async () => {
    lamp.deaf = false;
    await lamp.say('ON', level(20));
    await vi.waitFor(() => expect(shown()).toBe(level(20)), 5000);
    lamp.levels.length = 0;
  });

  it('keeps what the person set while old reports still come, and says it once', async () => {
    lamp.deaf = true;
    const sent = dim(80);
    expect(shown()).toBe(level(80));
    for (const old of [21, 22, 21]) await lamp.say('ON', level(old));
    await sent;
    await vi.waitFor(() => expect(lamp.levels).toEqual([level(80)]), 5000);
    expect(shown()).toBe(level(80));
    await lamp.say('ON', level(80));
    await vi.waitFor(() => expect(last()).toBe('confirmed'), 5000);
    expect(shown()).toBe(level(80));
    expect(lamp.levels).toHaveLength(1);
  }, 30_000);

  it('ends at the last of several values, however fast they came', async () => {
    await Promise.all([30, 45, 60, 75].map(dim));
    await vi.waitFor(() => expect(lamp.levels.at(-1)).toBe(level(75)), 5000);
    await vi.waitFor(() => expect(shown()).toBe(level(75)), 5000);
    expect(lamp.levels.length).toBeLessThanOrEqual(4);
    // Nothing older comes after the last one.
    await new Promise((done) => setTimeout(done, 400));
    expect(lamp.levels.at(-1)).toBe(level(75));
  }, 30_000);

  it('sends nothing without a network, and nothing late when it is back', async () => {
    phone.loseNetwork();
    await vi.waitFor(() => expect(home.home.getSnapshot().offline).toBe(true), 5000);
    await dim(90);
    await lamp.say('ON', level(33));
    phone.reachable = true;
    await vi.waitFor(() => expect(home.home.getSnapshot().offline).toBe(false), 10_000);
    await vi.waitFor(() => expect(shown()).toBe(level(33)), 5000);
    expect(lamp.levels).toEqual([]);
    await dim(40);
    await vi.waitFor(() => expect(lamp.levels).toEqual([level(40)]), 5000);
  }, 30_000);
});
