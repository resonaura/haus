/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { appKitBridge, type Pointer } from './appkit.js';
import { TrackpadClickGate } from './input.js';

/** Inspect this application's current event; no global event tap or input-monitoring prompt. */
export function macTrackpadInput(
  koffi: typeof import('koffi'),
  bridge: ReturnType<typeof appKitBridge>,
) {
  const cg = koffi.load('/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics');
  const io = koffi.load('/System/Library/Frameworks/IOKit.framework/IOKit');
  const cf = koffi.load('/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation');
  const objc = koffi.load('/usr/lib/libobjc.A.dylib');
  const selector = objc.func('void *sel_registerName(const char *)');
  const integer = objc.func('objc_msgSend', 'ulong', ['void *', 'void *']);
  const double = objc.func('objc_msgSend', 'double', ['void *', 'void *']);
  const copyEvent = cg.func('void *CGEventCopyIOHIDEvent(void *)');
  const senderId = io.func('uint64_t IOHIDEventGetSenderID(void *)');
  const matching = io.func('void *IORegistryEntryIDMatching(uint64_t)');
  const service = io.func('uint32_t IOServiceGetMatchingService(uint32_t, void *)');
  const search = io.func(
    'void *IORegistryEntrySearchCFProperty(uint32_t, str, void *, void *, uint32_t)',
  );
  const releaseService = io.func('int IOObjectRelease(uint32_t)');
  const makeString = cf.func('void *CFStringCreateWithCString(void *, str, uint32_t)');
  const equal = cf.func('bool CFEqual(void *, void *)');
  const release = cf.func('void CFRelease(void *)');
  const key: Pointer = makeString(null, 'HIDPointerAccelerationType', 0x08000100);
  const trackpad: Pointer = makeString(null, 'HIDTrackpadAcceleration', 0x08000100);
  const cache = new Map<bigint | number, boolean>();
  const app = bridge.id(bridge.klass('NSApplication'), 'sharedApplication');
  const info = bridge.id(bridge.klass('NSProcessInfo'), 'processInfo');
  let closed = false;
  const gate = new TrackpadClickGate(
    () =>
      bridge.withAutoreleasePool(() => {
        if (closed) return undefined;
        const event = bridge.id(app, 'currentEvent');
        if (!event || integer(event, selector('type')) !== 2) return undefined; // left mouse up
        const time: number = double(event, selector('timestamp')) * 1000;
        const cgEvent = bridge.id(event, 'CGEvent');
        const hid: Pointer = cgEvent ? copyEvent(cgEvent) : null;
        if (!hid) return { time, trackpad: false };
        try {
          const id: bigint | number = senderId(hid);
          if (!id) return { time, trackpad: false };
          let result = cache.get(id);
          if (result === undefined) {
            const dictionary: Pointer = matching(id);
            const entry: number = dictionary ? service(0, dictionary) : 0;
            if (!entry) return { time, trackpad: false };
            try {
              const property: Pointer = search(entry, 'IOService', key, null, 3);
              try {
                result = Boolean(property && equal(property, trackpad));
              } finally {
                if (property) release(property);
              }
            } finally {
              releaseService(entry);
            }
            if (cache.size >= 16) {
              const first = cache.keys().next().value;
              if (first !== undefined) cache.delete(first);
            }
            cache.set(id, result);
          }
          return { time, trackpad: result };
        } finally {
          release(hid);
        }
      }),
    () => double(info, selector('systemUptime')) * 1000,
  );
  return {
    claim: () => gate.claim(),
    close() {
      if (closed) return;
      closed = true;
      cache.clear();
      if (key) release(key);
      if (trackpad) release(trackpad);
    },
  };
}
