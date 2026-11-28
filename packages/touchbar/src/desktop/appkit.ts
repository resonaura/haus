/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
export type Pointer = bigint | null;

/** The Touch Bar adapter runs exclusively on the AppKit main thread. */
export function appKitBridge(koffi: typeof import('koffi')) {
  koffi.load('/System/Library/Frameworks/AppKit.framework/AppKit');
  const objc = koffi.load('/usr/lib/libobjc.A.dylib');
  if (!koffi.load('/usr/lib/libSystem.B.dylib').func('int pthread_main_np(void)')())
    throw new Error('Touch Bar requires the AppKit main thread.');
  const lookup = objc.func('void *objc_lookUpClass(const char *)'),
    selector = objc.func('void *sel_registerName(const char *)');
  const id = objc.func('objc_msgSend', 'void *', ['void *', 'void *']);
  const send = objc.func('objc_msgSend', 'void', ['void *', 'void *']);
  const object = objc.func('objc_msgSend', 'void', ['void *', 'void *', 'void *']);
  const integer = objc.func('objc_msgSend', 'void', ['void *', 'void *', 'long']);
  const flag = objc.func('objc_msgSend', 'void', ['void *', 'void *', 'bool']);
  const push = objc.func('void *objc_autoreleasePoolPush(void)'),
    pop = objc.func('void objc_autoreleasePoolPop(void *)');
  const selectors = new Map<string, Pointer>();
  const sel = (name: string): Pointer => {
    const cached = selectors.get(name);
    if (cached !== undefined) return cached;
    const value: Pointer = selector(name);
    selectors.set(name, value);
    return value;
  };
  return {
    klass: (name: string): Pointer => lookup(name),
    id: (target: Pointer, name: string): Pointer => id(target, sel(name)),
    send: (target: Pointer, name: string) => send(target, sel(name)),
    object: (target: Pointer, name: string, value: Pointer) => object(target, sel(name), value),
    integer: (target: Pointer, name: string, value: number) => integer(target, sel(name), value),
    flag: (target: Pointer, name: string, value: boolean) => flag(target, sel(name), value),
    withAutoreleasePool<T>(fn: () => T): T {
      const pool: Pointer = push();
      try {
        return fn();
      } finally {
        pop(pool);
      }
    },
  };
}
