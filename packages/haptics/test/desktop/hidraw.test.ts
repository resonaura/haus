/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, writeFile, symlink, rm } from 'node:fs/promises';
import { fstatSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appleActuatorDescriptor } from '../../src/desktop/descriptor.js';
import { openHidrawActuator, rawHidIo, t2Actuation } from '../../src/desktop/hidraw.js';
import { DEFAULT_HAPTICS } from '../../src/contracts.js';

const descriptor = Uint8Array.from([
  0x06, 0, 0xff, 0x09, 0x0d, 0xa1, 1, 0x85, 0x53, 0x75, 8, 0x95, 13, 0x91, 2, 0xc0,
]);
it('accepts only the exact actuator application collection and output shape', () => {
  expect(appleActuatorDescriptor(descriptor)).toBe(true);
  for (const [offset, value] of [
    [4, 12],
    [8, 0x22],
    [12, 12],
    [13, 0x81],
  ] as const) {
    const bytes = descriptor.slice();
    bytes[offset] = value;
    expect(appleActuatorDescriptor(bytes)).toBe(false);
  }
  expect(appleActuatorDescriptor(descriptor.subarray(0, 15))).toBe(false);
  expect(appleActuatorDescriptor(Uint8Array.from([0xfe, 3, 1]))).toBe(false);
  const reports = ['detent', 'power-on', 'power-off', 'lock', 'unlock'].map((kind) =>
    t2Actuation(DEFAULT_HAPTICS, kind as 'detent' | 'power-on' | 'power-off' | 'lock' | 'unlock'),
  );
  expect(new Set(reports.map((r) => r.toString('hex'))).size).toBe(5);
  for (const report of reports) {
    expect(report.length).toBe(14);
    expect(report[0]).toBe(0x53);
    expect(report[2]).toBeLessThanOrEqual(38);
    expect(report.subarray(4).every((b) => b === 0)).toBe(true);
  }
});

it('uses SET_REPORT output with exact Linux ABI, never feature or persistent click configuration', async () => {
  const ioctl = vi.fn((_fd: number, request: number, bytes: Buffer) => {
    if (request === 0x80084803) {
      bytes.writeUInt32LE(3);
      bytes.writeUInt16LE(0x05ac, 4);
      bytes.writeUInt16LE(0x27e, 6);
    }
    if (request === 0x80044801) bytes.writeUInt32LE(descriptor.length);
    if (request === 0x90044802) Buffer.from(descriptor).copy(bytes, 4);
    return bytes.length;
  });
  const raw = rawHidIo(ioctl);
  expect(raw.info(4)).toEqual({ bus: 3, vendor: 0x05ac, product: 0x27e });
  expect([...raw.descriptor(4)]).toEqual([...descriptor]);
  expect(await raw.output(4, t2Actuation(DEFAULT_HAPTICS, 'power-on'))).toBe(14);
  expect(ioctl.mock.calls.at(-1)?.[1]).toBe(0xc00e480b);
});

it('binds the T2 HID actuator to its own trackpad, probes silently and pins an in-flight fd through close', async () => {
  const root = await mkdtemp(join(tmpdir(), 'haus-hid-'));
  try {
    const paths = { hid: join(root, 'hid'), input: join(root, 'input'), dev: join(root, 'dev') };
    const physical = join(root, 'usb7/7-5');
    const motor = join(physical, '7-5:1.2/0003:05AC:027E.0001');
    const pointer = join(physical, '7-5:1.1/0003:05AC:027E.0002/input/input1');
    await mkdir(motor, { recursive: true });
    await mkdir(join(pointer, 'capabilities'), { recursive: true });
    await mkdir(join(paths.hid, 'hidraw0'), { recursive: true });
    await mkdir(join(paths.input, 'event0'), { recursive: true });
    await mkdir(join(paths.dev, 'input'), { recursive: true });
    await symlink(motor, join(paths.hid, 'hidraw0/device'));
    await symlink(pointer, join(paths.input, 'event0/device'));
    await writeFile(join(motor, 'uevent'), 'HID_ID=0003:000005AC:0000027E\n');
    await writeFile(join(pointer, 'properties'), '5');
    await writeFile(join(pointer, 'capabilities/rel'), '0');
    await writeFile(join(paths.dev, 'hidraw0'), '');
    await writeFile(join(paths.dev, 'input/event0'), '');
    let resolve: (value: number) => void = () => {
      throw new Error('No pending report');
    };
    const output = vi.fn(
      (_fd: number, _report: Buffer) =>
        new Promise<number>((done) => {
          resolve = done;
        }),
    );
    const io = {
      info: () => ({ bus: 3, vendor: 0x05ac, product: 0x27e }),
      descriptor: () => descriptor,
      output,
    };
    const port = openHidrawActuator(io, paths);
    expect(port.capability).toBe('available');
    expect(output).not.toHaveBeenCalled();
    expect(port.claimInput('keyboard')).toBe(false);
    const pending = port.pulse(DEFAULT_HAPTICS, 'power-on');
    const fd = output.mock.calls[0][0];
    port.close();
    expect(() => fstatSync(fd)).not.toThrow();
    resolve(14);
    expect(await pending).toBe(true);
    expect(() => fstatSync(fd)).toThrow();
    expect(await port.pulse(DEFAULT_HAPTICS, 'power-off')).toBe(false);
    await writeFile(join(motor, 'uevent'), 'HID_ID=0003:000005AC:00000265\n');
    expect(openHidrawActuator(io, paths).capability).toBe('unsupported');
    expect(output).toHaveBeenCalledOnce();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
