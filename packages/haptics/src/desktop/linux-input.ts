/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { closeSync, constants, openSync, readFileSync, readdirSync, readSync } from 'node:fs';
import { join } from 'node:path';
import { TrackpadClickGate } from './input.js';
import { kernelBit } from './bits.js';
export type PointerWaiter = (fds: readonly number[]) => Promise<boolean>;

export function linuxPointerWaiter(koffi: typeof import('koffi')): PointerWaiter {
  const poll = koffi.load('libc.so.6').func('int poll(void *, unsigned long, int)');
  return (fds) =>
    new Promise((resolve, reject) => {
      const buffer = Buffer.alloc(fds.length * 8);
      fds.forEach((fd, index) => {
        buffer.writeInt32LE(fd, index * 8);
        buffer.writeInt16LE(1, index * 8 + 4);
      });
      poll.async(buffer, fds.length, 500, (error: Error | null, result: number) => {
        if (error) reject(error);
        else if (result < 0) reject(new Error('Pointer readiness failed.'));
        else resolve(result > 0);
      });
    });
}

/** Read only pointer buttons, without grabbing input or requesting access. Unknown devices deny feedback. */
export function linuxTrackpadInput(
  root: string,
  devices: string,
  target: string,
  now = Date.now,
  wait?: PointerWaiter,
  enabled = true,
) {
  const inputs: { name: string; fd: number }[] = [];
  let closed = false,
    readable = true;
  let latest: { time: number; trackpad: boolean } | undefined;
  const names = enabled ? readdirSync(root).filter((name) => /^event\d+$/.test(name)) : [];
  let pending = false,
    released = false;
  const release = () => {
    if (released) return;
    released = true;
    for (const input of inputs) closeSync(input.fd);
  };
  if (names.length > 64) readable = false;
  for (const name of names.slice(0, 64)) {
    try {
      const rel = readFileSync(join(root, name, 'device/capabilities/rel'), 'utf8');
      const props = readFileSync(join(root, name, 'device/properties'), 'utf8');
      if (
        name !== target &&
        !(kernelBit(rel, 0) && kernelBit(rel, 1)) &&
        !kernelBit(props, 2) &&
        !kernelBit(props, 7)
      )
        continue;
      inputs.push({
        name,
        fd: openSync(
          join(devices, name),
          constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW,
        ),
      });
    } catch {
      // A pointer whose events cannot be inspected makes the click's identity ambiguous.
      readable = false;
    }
  }
  const bytes = Buffer.alloc(24 * 64);
  const drain = () => {
    for (const input of inputs) {
      let drained = false;
      try {
        for (let batch = 0; batch < 16; batch++) {
          let count: number;
          try {
            count = readSync(input.fd, bytes);
          } catch (error) {
            if (error instanceof Error && 'code' in error && error.code === 'EAGAIN') {
              drained = true;
              break;
            }
            throw error;
          }
          if (count === 0) {
            drained = true;
            break;
          }
          if (count % 24 !== 0) {
            readable = false;
            return undefined;
          }
          for (let offset = 0; offset < count; offset += 24) {
            const type = bytes.readUInt16LE(offset + 16),
              code = bytes.readUInt16LE(offset + 18);
            if (type === 0 && code === 3) {
              latest = undefined;
              readable = false;
              return undefined;
            } // SYN_DROPPED
            if (type !== 1 || code !== 0x110 || bytes.readInt32LE(offset + 20) !== 0) continue;
            const time =
              Number(bytes.readBigInt64LE(offset)) * 1000 +
              Number(bytes.readBigInt64LE(offset + 8)) / 1000;
            if (!latest || time > latest.time) latest = { time, trackpad: input.name === target };
            else if (time === latest.time && input.name !== target) latest.trackpad = false;
          }
        }
      } catch {
        readable = false;
        return undefined;
      }
      if (!drained) return undefined;
    }
    return latest;
  };
  const gate = new TrackpadClickGate(() => {
    if (closed || !enabled) return undefined;
    if (!readable) throw new Error('Pointer input is unreadable or its events were lost.');
    const current = readdirSync(root).filter((name) => /^event\d+$/.test(name));
    if (current.slice().sort().join() !== names.slice().sort().join())
      throw new Error('Pointer devices changed.');
    return drain();
  }, now);
  if (wait && inputs.length && readable) {
    pending = true;
    void (async () => {
      try {
        while (!closed && readable) {
          const ready = await wait(inputs.map((input) => input.fd));
          if (!closed && ready) drain();
        }
      } catch {
        readable = false;
      } finally {
        pending = false;
        if (closed || !readable) release();
      }
    })();
  }
  return {
    claim: () => gate.claim(),
    close() {
      if (closed) return;
      closed = true;
      if (!pending) release();
    },
  };
}
