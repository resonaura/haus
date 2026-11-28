/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DEFAULT_HAPTICS } from '../../src/contracts.js';
import { openLinuxActuator } from '../../src/desktop/linux.js';

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'haus-ff-'));
  const sys = join(root, 'sys'),
    dev = join(root, 'dev');
  await mkdir(dev);
  const add = async (name: string, props: string, ff: string) => {
    await mkdir(join(sys, name, 'device/capabilities'), { recursive: true });
    await writeFile(join(sys, name, 'device/properties'), props);
    await writeFile(join(sys, name, 'device/capabilities/ff'), ff);
    await writeFile(join(dev, name), '');
  };
  return { root, sys, dev, add, close: () => rm(root, { recursive: true, force: true }) };
}

it('only opens a haptic clickpad, reuses one effect ID and erases its effect on close', async () => {
  const { sys, dev, add, close } = await fixture();
  try {
    await add('event0', '0', '8000 0'); // joystick: never an eligible pointer
    await add('event1', '5', '0'); // ordinary clickpad: no FF
    await add('event2', '81', '8000 0'); // pointer + pressurepad + FF_HAPTIC
    const upload = vi.fn((_fd: number, effect: Buffer) => {
      effect.writeInt16LE(4, 2);
      return 0;
    });
    const remove = vi.fn(() => 0),
      port = openLinuxActuator({ upload, remove }, sys, dev);
    expect(port.capability).toBe('available');
    expect(port.pulse(DEFAULT_HAPTICS, 'power-on')).toBe(true);
    expect(port.pulse(DEFAULT_HAPTICS, 'detent')).toBe(true);
    expect(upload.mock.calls[0][1].readInt16LE(2)).toBe(4);
    expect(upload.mock.calls[1][1].readInt16LE(2)).toBe(4);
    const written = await readFile(join(dev, 'event2'));
    expect(written.length).toBe(48);
    expect(written.readUInt16LE(16)).toBe(0x15);
    expect(written.readUInt16LE(18)).toBe(4);
    expect(written.readInt32LE(20)).toBe(1);
    expect((await readFile(join(dev, 'event0'))).length).toBe(0);
    port.close();
    port.close();
    expect(remove).toHaveBeenCalledOnce();
    expect(port.pulse(DEFAULT_HAPTICS, 'power-on')).toBe(false);
  } finally {
    await close();
  }
});

it('reports permission denial without attempting an effect or escalating input access', async () => {
  const { sys, dev, add, close } = await fixture();
  try {
    await add('event0', '5', '8000 0');
    const io = { upload: vi.fn(() => 0), remove: vi.fn(() => 0) };
    const denied = openLinuxActuator(io, sys, dev, () => {
      throw Object.assign(new Error('Denied'), { code: 'EACCES' });
    });
    expect(denied.capability).toBe('denied');
    expect(denied.pulse(DEFAULT_HAPTICS, 'power-on')).toBe(false);
    expect(io.upload).not.toHaveBeenCalled();
    await writeFile(join(sys, 'event0/device/capabilities/ff'), '0');
    expect(openLinuxActuator(io, sys, dev).capability).toBe('unsupported');
  } finally {
    await close();
  }
});
