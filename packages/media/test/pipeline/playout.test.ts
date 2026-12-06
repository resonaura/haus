/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const wall = vi.hoisted(() => ({ ms: 0 }));
vi.mock('node:timers/promises', () => ({
  setTimeout: vi.fn(async (ms: number, _value: unknown, options: { signal: AbortSignal }) => {
    options.signal.throwIfAborted();
    wall.ms += ms;
  }),
}));
import { VideoPlayoutClock } from '../../src/pipeline/playout.js';
beforeEach(() => {
  wall.ms = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => wall.ms);
});
afterEach(() => vi.restoreAllMocks());

it.each([24, 30, 60])(
  'paces a transport burst at its original %i fps without an audio device',
  async (fps) => {
    const clock = new VideoPlayoutClock(() => undefined, new AbortController().signal);
    const presented: number[] = [];
    for (let i = 0; i <= fps; i++) {
      expect(await clock.wait(i / fps)).toBe(true);
      presented.push(wall.ms);
    }
    expect(presented.at(-1)).toBeCloseTo(1000, 0);
    for (let i = 1; i < presented.length; i++)
      expect(presented[i]! - presented[i - 1]!).toBeCloseTo(1000 / fps, 0);
  },
);

it('drops expired pictures after a stall rather than emitting the backlog in a burst', async () => {
  const clock = new VideoPlayoutClock(() => undefined, new AbortController().signal);
  for (let i = 0; i < 4; i++) await clock.wait(i / 30);
  wall.ms += 180;
  const accepted: { media: number; wall: number }[] = [];
  for (let i = 4; i <= 15; i++)
    if (await clock.wait(i / 30)) accepted.push({ media: i / 30, wall: wall.ms });
  expect(accepted[0]?.media).toBeCloseTo(8 / 30);
  expect(accepted[0]?.wall).toBeCloseTo(280);
  for (let i = 1; i < accepted.length; i++)
    expect(accepted[i]!.wall - accepted[i - 1]!.wall).toBeGreaterThanOrEqual(15);
  expect(accepted.at(-1)?.wall).toBeCloseTo(500);
});

it('joins the audio clock and continues from its last reference if the device fails', async () => {
  let audio = false;
  const clock = new VideoPlayoutClock(
    () => (audio ? wall.ms / 1000 : undefined),
    new AbortController().signal,
  );
  for (let i = 0; i <= 30; i++) {
    if (i === 10) audio = true;
    if (i === 20) audio = false;
    expect(await clock.wait(i / 30)).toBe(true);
    expect(wall.ms).toBeCloseTo((i * 1000) / 30, 0);
  }
});

it('preserves silent recording pictures and resumes cadence after a decode stall', async () => {
  const clock = new VideoPlayoutClock(() => undefined, new AbortController().signal, {
    live: false,
  });
  for (let i = 0; i < 4; i++) expect(await clock.wait(i / 30)).toBe(true);
  wall.ms += 180;
  let previous = wall.ms - 100;
  for (let i = 4; i < 12; i++) {
    expect(await clock.wait(i / 30)).toBe(true);
    expect(wall.ms - previous).toBeGreaterThanOrEqual(30);
    previous = wall.ms;
  }
});

it('does not turn late audio telemetry packets into alternating fast and slow picture bursts', async () => {
  const clock = new VideoPlayoutClock(
    () => wall.ms / 1000 + (Math.floor(wall.ms / 20) % 2 ? 0.012 : -0.012),
    new AbortController().signal,
  );
  const pictures: number[] = [];
  for (let i = 0; i <= 60; i++) {
    expect(await clock.wait(i / 30)).toBe(true);
    pictures.push(wall.ms);
  }
  for (let i = 1; i < pictures.length; i++) {
    const gap = pictures[i]! - pictures[i - 1]!;
    expect(gap).toBeGreaterThan(30);
    expect(gap).toBeLessThan(37);
  }
});

it('rejects invalid timing and cancels pending presentation without another picture', async () => {
  const abort = new AbortController();
  const clock = new VideoPlayoutClock(() => undefined, abort.signal);
  await expect(clock.wait(NaN)).rejects.toThrow('timestamp');
  await clock.wait(2);
  await expect(clock.wait(1)).rejects.toThrow('backwards');
  abort.abort();
  await expect(clock.wait(3)).rejects.toMatchObject({ name: 'AbortError' });
});

it('re-anchors live playback after real-time clock skew or post-stall offset instead of freezing', async () => {
  const clock = new VideoPlayoutClock(() => undefined, new AbortController().signal, {
    live: true,
  });
  for (let i = 0; i < 4; i++) expect(await clock.wait(i / 30)).toBe(true);
  // Simulate a 120ms stream stall followed by real-time 30fps frames with unchanged media PTS.
  wall.ms += 120;
  const presented: number[] = [];
  for (let i = 4; i < 20; i++) {
    wall.ms += 33;
    if (await clock.wait(i / 30)) presented.push(i);
  }
  expect(presented.length).toBeGreaterThanOrEqual(8);
  expect(presented.at(-1)).toBe(19);
});

it('re-aligns live video with an active audio clock after a sustained video stall', async () => {
  const clock = new VideoPlayoutClock(() => wall.ms / 1000, new AbortController().signal, {
    live: true,
  });
  for (let i = 0; i < 4; i++) expect(await clock.wait(i / 30)).toBe(true);
  wall.ms += 200;
  const presented: number[] = [];
  for (let i = 4; i < 20; i++) {
    wall.ms += 33;
    if (await clock.wait(i / 30)) presented.push(i);
  }
  expect(presented.length).toBeGreaterThanOrEqual(8);
  expect(presented.at(-1)).toBe(19);
});
