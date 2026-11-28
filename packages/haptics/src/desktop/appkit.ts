/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

export type Pointer = bigint | null;
export function appKitBridge(koffi: typeof import('koffi')) {
  const objc = koffi.load('/usr/lib/libobjc.A.dylib');
  const system = koffi.load('/usr/lib/libSystem.B.dylib');
  koffi.load('/System/Library/Frameworks/AppKit.framework/AppKit');
  if (!system.func('int pthread_main_np(void)')())
    throw new Error('AppKit requires the main thread.');
  const push = objc.func('void *objc_autoreleasePoolPush(void)');
  const pop = objc.func('void objc_autoreleasePoolPop(void *)');
  const klass = objc.func('void *objc_lookUpClass(str)');
  const selector = objc.func('void *sel_registerName(str)');
  const message = objc.func('objc_msgSend', 'void *', ['void *', 'void *']);
  return {
    klass: (name: string): Pointer => klass(name),
    id: (object: Pointer, name: string): Pointer => message(object, selector(name)),
    withAutoreleasePool: <T>(run: () => T): T => {
      const pool = push();
      try {
        return run();
      } finally {
        pop(pool);
      }
    },
  };
}
