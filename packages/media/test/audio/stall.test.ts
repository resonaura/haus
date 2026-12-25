/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { PassThrough } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { describe, expect, it } from 'vitest';
import type { PcmFrame, PcmOutput } from '../../src/audio/output.js';
import { DecodedAudio } from '../../src/audio/player/session.js';
import { MediaRuntime } from '../../src/pipeline/tools.js';

const FRAME = 0.02;
const PACKET = Buffer.alloc(48000 * FRAME * 8, 1);

/** A device whose time goes on through silence, as that of the native output does. */
function device() {
  const written: { time: number; at: number; early: number }[] = [];
  let begun: { time: number; wall: number } | undefined;
  const now = () => (begun ? begun.time + (performance.now() - begun.wall) / 1000 : 0);
  const output: PcmOutput = {
    get clock() {
      return begun ? { time: now(), updatedAt: performance.now() } : undefined;
    },
    closed: new Promise(() => undefined),
    write: (frame: PcmFrame) => {
      written.push({ time: frame.time, at: performance.now(), early: frame.time - now() });
      return Promise.resolve();
    },
    start: (time) => {
      begun = { time, wall: performance.now() };
      return Promise.resolve();
    },
    volume: () => undefined,
    end: () => Promise.resolve(),
    close: () => Promise.resolve(),
  };
  return { output, written };
}

/** Plays a live source that sends nothing for `stall` seconds and is `behind` ever after. */
async function play(stall: number, behind: number) {
  const { output, written } = device();
  const abort = new AbortController();
  const audio = new DecodedAudio(
    new MediaRuntime(),
    { controls: () => ({ muted: false, volume: 1 }), output: () => Promise.resolve(output) },
    abort.signal,
    true,
  );
  const pipe = new PassThrough();
  audio.attach(pipe);
  audio.setOrigin(0);
  let sent = 0;
  const send = (until: number) => {
    for (; sent * FRAME < until; sent++) pipe.write(PACKET);
  };
  send(0.2);
  await audio.presentedFrame(0);
  const begun = performance.now();
  const elapsed = () => (performance.now() - begun) / 1000;
  while (elapsed() < 0.3) {
    send(elapsed() + 0.2);
    await delay(5);
  }
  await delay(stall * 1000);
  const resumed = performance.now();
  while (performance.now() - resumed < 2000) {
    send(elapsed() + 0.2 - behind);
    await delay(5);
  }
  pipe.end();
  abort.abort();
  await audio.close();
  return written.filter(({ at }) => at - resumed > 1500);
}

describe('live sound after the source stood still', () => {
  it('comes back when the source stays behind', async () => {
    const heard = await play(0.6, 0.6);
    expect(heard.length).toBeGreaterThan(10);
    expect(Math.min(...heard.map(({ early }) => early))).toBeGreaterThan(-FRAME);
    // Not much later than the pictures, which are shown as soon as they arrive.
    expect(Math.max(...heard.map(({ early }) => early))).toBeLessThan(0.3);
  });

  it('keeps its time when the source catches up', async () => {
    const heard = await play(0.6, 0);
    expect(heard.length).toBeGreaterThan(10);
    for (const { time } of heard)
      expect(Math.abs(time / FRAME - Math.round(time / FRAME))).toBeLessThan(1e-6);
    expect(Math.min(...heard.map(({ early }) => early))).toBeGreaterThan(0.1);
  });
});
