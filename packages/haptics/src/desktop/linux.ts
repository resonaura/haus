/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { closeSync, constants, openSync, readFileSync, readdirSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { endianness } from 'node:os';
import type { HapticEffect, HapticPreferences } from '../contracts.js';
import { unavailable, type HapticBackend } from '../backend.js';
import { hapticProfile } from './profile.js';
import { linuxTrackpadInput, linuxPointerWaiter, type PointerWaiter } from './linux-input.js';
import { openHidrawActuator, rawHidIo } from './hidraw.js';

import { kernelBit } from './bits.js';
export { kernelBit } from './bits.js';

export function linuxEffect(
  preferences: HapticPreferences,
  haptic: boolean,
  id = -1,
  kind: HapticEffect = 'power-on',
): Buffer {
  // Linux LP64 ff_effect: 14-byte header, 2-byte alignment, 32-byte union.
  const effect = Buffer.alloc(48);
  effect.writeUInt16LE(haptic ? 0x4f : 0x51, 0);
  effect.writeInt16LE(id, 2);
  const { durationMs, strength, tones } = hapticProfile(preferences, kind);
  effect.writeUInt16LE(durationMs, 10);
  if (haptic) {
    effect.writeUInt16LE(0x1003, 16); // HID Haptics Waveform Click, never replaces automatic click.
    effect.writeUInt16LE(Math.round(strength * 100), 22);
  } else {
    effect.writeUInt16LE(0x5a, 16); // FF_SINE
    effect.writeUInt16LE(Math.round(1000 / tones[0].hz), 18);
    effect.writeInt16LE(Math.round(strength * 32767), 20);
    effect.writeUInt16LE(2, 26);
    effect.writeUInt16LE(3, 30); // bounded envelope attack/fade
  }
  return effect;
}

export function linuxActuator(
  koffi: typeof import('koffi'),
  root = '/sys/class/input',
  devices = '/dev/input',
  activation = true,
): HapticBackend {
  if (!['x64', 'arm64'].includes(process.arch))
    return unavailable('Haptic input requires a 64-bit Linux input driver.');
  const libc = koffi.load('libc.so.6');
  const ioctl = libc.func('ioctl', 'int', ['int', 'ulong', 'void *']);
  const erase = libc.func('ioctl', 'int', ['int', 'ulong', 'int']);
  const wait = linuxPointerWaiter(koffi);
  const ff = openLinuxActuator(
    {
      upload: (fd, effect) => ioctl(fd, 0x40304580, effect),
      remove: (fd, id) => erase(fd, 0x40044581, id),
    },
    root,
    devices,
    undefined,
    wait,
    activation,
  );
  if (ff.capability === 'available') return ff;
  const raw = openHidrawActuator(
    rawHidIo(
      ioctl,
      (fd, request, bytes) =>
        new Promise<number>((resolve, reject) => {
          ioctl.async(fd, request, bytes, (error: Error | null, value: number) =>
            error ? reject(error) : resolve(value),
          );
        }),
    ),
    undefined,
    undefined,
    wait,
    activation,
  );
  return raw.capability === 'available' || ff.capability !== 'denied' ? raw : ff;
}

export function openLinuxActuator(
  io: {
    readonly upload: (fd: number, effect: Buffer) => number;
    readonly remove: (fd: number, id: number) => number;
  },
  root: string,
  devices: string,
  openDevice = (path: string) =>
    openSync(path, constants.O_RDWR | constants.O_NONBLOCK | constants.O_NOFOLLOW),
  wait?: PointerWaiter,
  activation = true,
): HapticBackend {
  if (!['x64', 'arm64'].includes(process.arch) || endianness() !== 'LE')
    return unavailable('Haptic input requires a little-endian 64-bit Linux input driver.');
  let denied = false;
  for (const name of readdirSync(root)
    .filter((name) => /^event\d+$/.test(name))
    .sort()) {
    let fd: number | undefined;
    try {
      const properties = readFileSync(join(root, name, 'device/properties'), 'utf8');
      const capabilities = readFileSync(join(root, name, 'device/capabilities/ff'), 'utf8');
      // Require a pointer/clickpad; never send effects to a joystick or other actuator.
      if (!kernelBit(properties, 0) || (!kernelBit(properties, 2) && !kernelBit(properties, 7)))
        continue;
      const haptic = kernelBit(capabilities, 0x4f);
      if (!haptic && !(kernelBit(capabilities, 0x51) && kernelBit(capabilities, 0x5a))) continue;
      fd = openDevice(join(devices, name));
      const device = fd;
      const input = linuxTrackpadInput(root, devices, name, Date.now, wait, activation);
      let id = -1,
        closed = false;
      return {
        capability: 'available',
        description: haptic ? 'Linux haptic touchpad' : 'Linux force-feedback touchpad',
        claimInput: (source) => source === 'pointer' && !closed && input.claim(),
        pulse(preferences, kind) {
          if (closed) return false;
          const effect = linuxEffect(preferences, haptic, id, kind);
          if (io.upload(device, effect) < 0) return false;
          id = effect.readInt16LE(2);
          const event = Buffer.alloc(24);
          event.writeUInt16LE(0x15, 16);
          event.writeUInt16LE(id, 18);
          event.writeInt32LE(1, 20);
          return writeSync(device, event) === event.length;
        },
        close() {
          if (closed) return;
          closed = true;
          input.close();
          try {
            if (id >= 0) io.remove(device, id);
          } finally {
            closeSync(device);
          }
        },
      };
    } catch (error) {
      if (fd !== undefined) closeSync(fd);
      if (
        error instanceof Error &&
        'code' in error &&
        ['EACCES', 'EPERM'].includes(String(error.code))
      )
        denied = true;
      else if (
        !(error instanceof Error) ||
        !('code' in error) ||
        !['ENOENT', 'ENODEV'].includes(String(error.code))
      )
        throw error;
    }
  }
  return denied
    ? unavailable('The session has no access to the haptic touchpad.', 'denied')
    : unavailable('No touchpad driver exposes programmable haptic feedback.');
}
