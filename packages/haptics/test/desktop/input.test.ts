/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { expect, it, vi } from 'vitest';
import { fstatSync } from 'node:fs';
import { TrackpadClickGate } from '../../src/desktop/input.js';
import { linuxTrackpadInput } from '../../src/desktop/linux-input.js';
import { mkdir, mkdtemp, rm, writeFile, appendFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

it('claims a fresh trackpad release once and excludes mouse, unknown, old and future input', () => {
  let event: { time: number; trackpad: boolean } | undefined;
  const gate = new TrackpadClickGate(
    () => event,
    () => 1000,
  );
  expect(gate.claim()).toBe(false);
  for (const next of [
    { time: 990, trackpad: false },
    { time: 500, trackpad: true },
    { time: 1001, trackpad: true },
  ]) {
    event = next;
    expect(gate.claim()).toBe(false);
  }
  event = { time: 999, trackpad: true };
  expect(gate.claim()).toBe(true);
  expect(gate.claim()).toBe(false);
});

it('attributes Linux releases to the originating pointer and rejects mouse clicks even after trackpad use', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'haus-input-')),
    sys = join(dir, 'sys'),
    dev = join(dir, 'dev');
  await mkdir(dev);
  const release = (ms: number) => {
    const bytes = Buffer.alloc(24);
    bytes.writeBigInt64LE(BigInt(Math.floor(ms / 1000)), 0);
    bytes.writeBigInt64LE(BigInt(ms % 1000) * 1000n, 8);
    bytes.writeUInt16LE(1, 16);
    bytes.writeUInt16LE(0x110, 18);
    return bytes;
  };
  for (const [name, props] of [
    ['event0', '5'],
    ['event1', '0'],
  ]) {
    await mkdir(join(sys, name, 'device/capabilities'), { recursive: true });
    await writeFile(join(sys, name, 'device/capabilities/rel'), '3');
    await writeFile(join(sys, name, 'device/properties'), props);
    await writeFile(join(dev, name), '');
  }
  const input = linuxTrackpadInput(sys, dev, 'event0', () => 1000);
  try {
    await appendFile(join(dev, 'event0'), release(950));
    expect(input.claim()).toBe(true);
    expect(input.claim()).toBe(false);
    await appendFile(join(dev, 'event0'), release(980));
    await appendFile(join(dev, 'event1'), release(990));
    expect(input.claim()).toBe(false);
    await appendFile(join(dev, 'event0'), release(999));
    expect(input.claim()).toBe(true);
    await mkdir(join(sys, 'event2'));
    expect(() => input.claim()).toThrow('changed');
  } finally {
    input.close();
    await rm(dir, { recursive: true, force: true });
  }
});

it('drains pointer traffic on readiness before a command and retains fds until the pending poll ends', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'haus-input-pump-')),
    sys = join(dir, 'sys'),
    dev = join(dir, 'dev');
  await mkdir(dev);
  await mkdir(join(sys, 'event0/device/capabilities'), { recursive: true });
  await writeFile(join(sys, 'event0/device/capabilities/rel'), '0');
  await writeFile(join(sys, 'event0/device/properties'), '5');
  await writeFile(join(dev, 'event0'), '');
  let wake: (ready: boolean) => void = () => {
    throw new Error('No poll');
  };
  let polls = 0,
    fd = -1;
  const wait = (fds: readonly number[]) =>
    new Promise<boolean>((resolve) => {
      polls++;
      fd = fds[0];
      wake = resolve;
    });
  const input = linuxTrackpadInput(sys, dev, 'event0', () => 1000, wait);
  try {
    for (let i = 0; i < 20; i++) {
      const motion = Buffer.alloc(24 * 64);
      for (let offset = 0; offset < motion.length; offset += 24)
        motion.writeUInt16LE(3, offset + 16);
      await appendFile(join(dev, 'event0'), motion);
      const previous = polls;
      wake(true);
      await vi.waitFor(() => expect(polls).toBeGreaterThan(previous));
    }
    const release = Buffer.alloc(24);
    release.writeBigInt64LE(999000n, 8);
    release.writeUInt16LE(1, 16);
    release.writeUInt16LE(0x110, 18);
    await appendFile(join(dev, 'event0'), release);
    const previous = polls;
    wake(true);
    await vi.waitFor(() => expect(polls).toBeGreaterThan(previous));
    expect(input.claim()).toBe(true);
    expect(input.claim()).toBe(false);
    input.close();
    expect(() => fstatSync(fd)).not.toThrow();
    wake(false);
    await vi.waitFor(() => expect(() => fstatSync(fd)).toThrow());
    const disabled = linuxTrackpadInput('/missing', '/missing', 'event0', Date.now, wait, false);
    expect(disabled.claim()).toBe(false);
    disabled.close();
  } finally {
    input.close();
    wake(false);
    await rm(dir, { recursive: true, force: true });
  }
});
