/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { closeSync, constants, openSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { unavailable, type HapticBackend } from '../backend.js';
import type { HapticEffect, HapticPreferences } from '../contracts.js';
import { appleActuatorDescriptor } from './descriptor.js';
import { kernelBit } from './bits.js';
import { linuxTrackpadInput, type PointerWaiter } from './linux-input.js';
import { hapticProfile } from './profile.js';

// Protocol facts independently encoded from KAIT2EN's T2 actuator investigation
// (ab16bebab2e0fd35cc3747ed1bebb8905de1c2d8). No kernel implementation is included.
const products = new Set([0x278, 0x27a, 0x27b, 0x27c, 0x27d, 0x27e, 0x27f, 0x280, 0x340]);
export interface HidrawIo {
  info(fd: number): { bus: number; vendor: number; product: number };
  descriptor(fd: number): Uint8Array;
  output(fd: number, bytes: Buffer): number | Promise<number>;
}

/** Plain Gaussian, with no persistent click configuration or host-click takeover. */
export function t2Actuation(preferences: HapticPreferences, kind: HapticEffect): Buffer {
  const report = Buffer.alloc(14);
  report[0] = 0x53;
  report[1] = 1;
  // Stay within the observed macOS Gaussian amplitude range (9..38), below device max 70.
  report[2] = Math.max(
    1,
    Math.min(
      38,
      Math.round(hapticProfile(preferences, kind).strength * (kind === 'lock' ? 65 : 54)),
    ),
  );
  report[3] = 0x8f; // Captured click duration parameter; not a millisecond count.
  return report;
}

function usbParent(path: string): string | undefined {
  const match = /^(.*\/\d+-[\d.]+)(?:\/|$)/.exec(path);
  return match?.[1];
}

export function openHidrawActuator(
  io: HidrawIo,
  paths = {
    hid: '/sys/class/hidraw',
    input: '/sys/class/input',
    dev: '/dev',
  },
  openDevice = (path: string) =>
    openSync(path, constants.O_RDWR | constants.O_NONBLOCK | constants.O_NOFOLLOW),
  wait?: PointerWaiter,
  activation = true,
): HapticBackend {
  let denied = false;
  let names: string[];
  try {
    names = readdirSync(paths.hid)
      .filter((n) => /^hidraw\d+$/.test(n))
      .slice(0, 64);
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT')
      return unavailable('No raw HID actuator transport is exposed.');
    throw error;
  }
  for (const name of names) {
    let fd: number | undefined;
    try {
      const base = join(paths.hid, name, 'device');
      const metadata = readFileSync(join(base, 'uevent'), 'utf8');
      const match = /^HID_ID=0003:000005AC:([\dA-Fa-f]{8})$/m.exec(metadata);
      if (!match || !products.has(Number.parseInt(match[1], 16))) continue;
      const parent = usbParent(realpathSync(base));
      if (!parent) continue;
      const target = readdirSync(paths.input)
        .filter((n) => /^event\d+$/.test(n))
        .find((n) => {
          const device = join(paths.input, n, 'device');
          const props = readFileSync(join(device, 'properties'), 'utf8');
          return (
            usbParent(realpathSync(device)) === parent &&
            kernelBit(props, 0) &&
            (kernelBit(props, 2) || kernelBit(props, 7))
          );
        });
      if (!target) continue;
      fd = openDevice(join(paths.dev, name));
      const info = io.info(fd);
      if (
        info.bus !== 3 ||
        info.vendor !== 0x05ac ||
        info.product !== Number.parseInt(match[1], 16) ||
        !appleActuatorDescriptor(io.descriptor(fd))
      ) {
        closeSync(fd);
        fd = undefined;
        continue;
      }
      const device = fd;
      const input = linuxTrackpadInput(
        paths.input,
        join(paths.dev, 'input'),
        target,
        Date.now,
        wait,
        activation,
      );
      let closed = false,
        pending = false;
      return {
        capability: 'available',
        description: 'Apple T2 actuator · direct HID (no Force Feedback driver)',
        controls: { input: 'trackpad', intensity: true, delay: true, profiles: true },
        claimInput: (source) => source === 'pointer' && !closed && input.claim(),
        async pulse(preferences, kind) {
          if (closed || pending) return false;
          const report = t2Actuation(preferences, kind);
          // SET_REPORT output goes through the HID transport, including devices without output_report.
          pending = true;
          try {
            return (await io.output(device, report)) === report.length;
          } finally {
            pending = false;
            if (closed) closeSync(device);
          }
        },
        close() {
          if (closed) return;
          closed = true;
          input.close();
          if (!pending) closeSync(device);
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
  return unavailable(
    denied
      ? 'Session access to the Apple actuator is denied. A seat uaccess rule is required.'
      : 'No supported Apple T2 raw HID actuator is exposed. The USB/BCE transport must enumerate it.',
    denied ? 'denied' : 'unsupported',
  );
}

export function rawHidIo(
  ioctl: (fd: number, request: number, bytes: Buffer) => number,
  output: (fd: number, request: number, bytes: Buffer) => number | Promise<number> = ioctl,
): HidrawIo {
  return {
    info(fd) {
      const bytes = Buffer.alloc(8);
      if (ioctl(fd, 0x80084803, bytes) < 0) throw new Error('HID identity query failed.');
      return {
        bus: bytes.readUInt32LE(0),
        vendor: bytes.readUInt16LE(4),
        product: bytes.readUInt16LE(6),
      };
    },
    descriptor(fd) {
      const length = Buffer.alloc(4);
      if (ioctl(fd, 0x80044801, length) < 0) throw new Error('HID descriptor size query failed.');
      const size = length.readUInt32LE();
      if (size < 1 || size > 4096) throw new Error('Invalid HID descriptor size.');
      const bytes = Buffer.alloc(4100);
      bytes.writeUInt32LE(size);
      if (ioctl(fd, 0x90044802, bytes) < 0) throw new Error('HID descriptor query failed.');
      return bytes.subarray(4, 4 + size);
    },
    output: (fd, bytes) => output(fd, 0xc000480b + bytes.length * 65536, bytes),
  };
}
