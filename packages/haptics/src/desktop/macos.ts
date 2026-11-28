/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
/* Actuator discovery and waveform dictionary adapted from os6/nospeaker (MIT),
 * Copyright (c) 2026 Cody Collier. See THIRD_PARTY_NOTICES/nospeaker-MIT.txt. */

import { appKitBridge, type Pointer } from './appkit.js';
import type { HapticBackend } from '../backend.js';
import { unavailable } from '../backend.js';
import { macTrackpadInput } from './macos-input.js';
import { hapticProfile } from './profile.js';

export function macActuator(koffi: typeof import('koffi'), activation = true): HapticBackend {
  const bridge = appKitBridge(koffi);
  const mt = koffi.load(
    '/System/Library/PrivateFrameworks/MultitouchSupport.framework/MultitouchSupport',
  );
  const cf = koffi.load('/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation');
  const objc = koffi.load('/usr/lib/libobjc.A.dylib');
  const createList = mt.func('void *MTDeviceCreateList(void)');
  const getId = mt.func('int32_t MTDeviceGetDeviceID(void *, _Out_ uint64_t *)');
  const builtIn = mt.func('bool MTDeviceIsBuiltIn(void *)');
  const create = mt.func('void *MTActuatorCreateFromDeviceID(uint64_t)');
  const open = mt.func('int32_t MTActuatorOpen(void *)');
  const close = mt.func('int32_t MTActuatorClose(void *)');
  const actuation = mt.func('void *MTActuationCreateFromDictionary(void *, int32_t)');
  const play = mt.func('int32_t MTActuationActuate(void *, void *, uint32_t, float, float)');
  const release = cf.func('void CFRelease(void *)');
  const count = cf.func('long CFArrayGetCount(void *)');
  const element = cf.func('void *CFArrayGetValueAtIndex(void *, long)');
  const selector = objc.func('void *sel_registerName(const char *)');
  const string = objc.func('objc_msgSend', 'void *', ['void *', 'void *', 'str']);
  const data = objc.func('objc_msgSend', 'void *', ['void *', 'void *', 'ulong']);
  const json = objc.func('objc_msgSend', 'void *', [
    'void *',
    'void *',
    'void *',
    'ulong',
    'void *',
  ]);
  const list: Pointer = createList();
  if (!list) return unavailable('No Force Touch trackpad was found.');
  let motor: Pointer = null;
  try {
    const devices: { id: bigint | number; builtIn: boolean }[] = [];
    for (let i = 0; i < count(list); i++) {
      const device: Pointer = element(list, i),
        id: (bigint | number)[] = [0n];
      if (device && getId(device, id) === 0) devices.push({ id: id[0], builtIn: builtIn(device) });
    }
    for (const device of devices.sort((a, b) => Number(b.builtIn) - Number(a.builtIn))) {
      const candidate: Pointer = create(device.id);
      if (!candidate) continue;
      if (open(candidate) === 0) {
        motor = candidate;
        break;
      }
      release(candidate);
    }
    if (!motor) {
      release(list);
      return unavailable('This trackpad has no available Force Touch actuator.');
    }
  } catch (error) {
    release(list);
    if (motor) {
      close(motor);
      release(motor);
    }
    throw error;
  }
  let input: ReturnType<typeof macTrackpadInput> | undefined;
  try {
    if (activation) input = macTrackpadInput(koffi, bridge);
  } catch (error) {
    close(motor);
    release(motor);
    release(list);
    throw error;
  }
  let closed = false;
  return {
    capability: 'available',
    description: 'Force Touch trackpad · nospeaker actuator',
    claimInput: (source) => source === 'pointer' && !closed && Boolean(input?.claim()),
    pulse(preferences, kind) {
      if (closed) return false;
      return bridge.withAutoreleasePool(() => {
        const { durationMs: ms, tones, strength } = hapticProfile(preferences, kind);
        const waveform = {
          BaseWaveform: { Type: 'Gaussian', Amplitude: 0, DurationMS: ms },
          Tones: tones.map(({ hz, amp }) => ({
            Type: 'Sine',
            Amplitude: amp,
            DurationMS: ms,
            DelayMS: 0,
            FrequencykHz: hz / 1000,
          })),
        };
        const text: Pointer = string(
          bridge.klass('NSString'),
          selector('stringWithUTF8String:'),
          JSON.stringify(waveform),
        );
        const bytes: Pointer = data(text, selector('dataUsingEncoding:'), 4);
        const dictionary: Pointer = json(
          bridge.klass('NSJSONSerialization'),
          selector('JSONObjectWithData:options:error:'),
          bytes,
          0,
          null,
        );
        if (!dictionary) return false;
        const effect: Pointer = actuation(dictionary, 0);
        if (!effect) return false;
        try {
          return play(effect, motor, 0, strength, 0) === 0;
        } finally {
          release(effect);
        }
      });
    },
    close() {
      if (!closed) {
        closed = true;
        input?.close();
        close(motor);
        release(motor);
        release(list);
      }
    },
  };
}
