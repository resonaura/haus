/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import * as koffi from 'koffi';
import { appKitBridge, type Pointer } from './appkit.js';
import type { TouchBarSnapshot } from '../index.js';

interface Dispatcher {
  handlers: Map<Pointer, (tag: number) => void>;
  targetClass: Pointer;
  action: Pointer;
  callback?: ReturnType<typeof koffi.register>;
  nextTag?: number;
}
declare global {
  var hausTouchBarDispatcher: Dispatcher | undefined;
}
// Objective-C keeps the IMP for process lifetime, including Bun hot remounts.
const dispatcher = (globalThis.hausTouchBarDispatcher ??= {
  handlers: new Map(),
  targetClass: null,
  action: null,
});

export function macTouchBar(
  onAction: (id: string, revision: number) => void,
  active: () => boolean,
  windowOwner?: () => Pointer,
) {
  const bridge = appKitBridge(koffi),
    objc = koffi.load('/usr/lib/libobjc.A.dylib');
  const sel = objc.func('void *sel_registerName(const char *)');
  const str = objc.func('objc_msgSend', 'void *', ['void *', 'void *', 'str']);
  const idObject = objc.func('objc_msgSend', 'void *', ['void *', 'void *', 'void *']);
  const button = objc.func('objc_msgSend', 'void *', [
    'void *',
    'void *',
    'void *',
    'void *',
    'void *',
  ]);
  const tag = objc.func('objc_msgSend', 'long', ['void *', 'void *']);
  if (!dispatcher.targetClass) {
    const allocate = objc.func('void *objc_allocateClassPair(void *, const char *, size_t)');
    const add = objc.func('bool class_addMethod(void *, void *, void *, const char *)');
    dispatcher.targetClass = allocate(bridge.klass('NSObject'), 'HausTouchBarAction', 0);
    if (!dispatcher.targetClass) throw new Error('Touch Bar target registration failed.');
    dispatcher.action = sel('hausTouchBarAction:');
    dispatcher.callback = koffi.register(
      (self: Pointer, _cmd: Pointer, sender: Pointer) =>
        dispatcher.handlers.get(self)?.(Number(tag(sender, sel('tag')))),
      koffi.pointer(koffi.proto('void HausTouchBarAction(void *, void *, void *)')),
    );
    if (!add(dispatcher.targetClass, dispatcher.action, dispatcher.callback, 'v@:@'))
      throw new Error('Touch Bar handler registration failed.');
    objc.func('void objc_registerClassPair(void *)')(dispatcher.targetClass);
  }
  const target = bridge.id(bridge.id(dispatcher.targetClass, 'alloc'), 'init');
  let bar: Pointer = null,
    owner: Pointer = null,
    closed = false;
  const clear = () => {
    if (owner && bridge.id(owner, 'touchBar') === bar) bridge.object(owner, 'setTouchBar:', null);
    if (bar) bridge.send(bar, 'release');
    if (owner) bridge.send(owner, 'release');
    bar = null;
    owner = null;
  };
  return {
    update(model: TouchBarSnapshot) {
      if (closed) return;
      bridge.withAutoreleasePool(() => {
        const app = bridge.id(bridge.klass('NSApplication'), 'sharedApplication');
        const window = windowOwner
          ? windowOwner()
          : (bridge.id(app, 'mainWindow') ?? bridge.id(app, 'keyWindow'));
        if (!window) return;
        clear();
        bar = bridge.id(bridge.id(bridge.klass('NSTouchBar'), 'alloc'), 'init');
        if (!bar) return;
        const items = bridge.id(bridge.klass('NSMutableArray'), 'array');
        const identifiers = bridge.id(bridge.klass('NSMutableArray'), 'array');
        const actions = new Map<number, (typeof model.items)[number]>();
        model.items.forEach((item) => {
          const identifier = str(
            bridge.klass('NSString'),
            sel('stringWithUTF8String:'),
            `app.haus.${item.id}`,
          );
          const custom = idObject(
            bridge.id(bridge.klass('NSCustomTouchBarItem'), 'alloc'),
            sel('initWithIdentifier:'),
            identifier,
          );
          const label = str(bridge.klass('NSString'), sel('stringWithUTF8String:'), item.label);
          const control = button(
            bridge.klass('NSButton'),
            sel('buttonWithTitle:target:action:'),
            label,
            target,
            dispatcher.action,
          );
          const token = (dispatcher.nextTag ?? 0x100000000) + 1;
          if (!Number.isSafeInteger(token))
            throw new Error('Touch Bar action identifiers exhausted.');
          dispatcher.nextTag = token;
          actions.set(token, item);
          bridge.integer(control, 'setTag:', token);
          bridge.flag(control, 'setEnabled:', !item.disabled);
          bridge.integer(control, 'setState:', item.selected ? 1 : 0);
          bridge.object(custom, 'setView:', control);
          bridge.object(items, 'addObject:', custom);
          bridge.object(identifiers, 'addObject:', identifier);
          bridge.send(custom, 'release');
        });
        bridge.object(
          bar,
          'setTemplateItems:',
          idObject(bridge.klass('NSSet'), sel('setWithArray:'), items),
        );
        bridge.object(bar, 'setDefaultItemIdentifiers:', identifiers);
        owner = window;
        bridge.send(owner, 'retain');
        bridge.object(owner, 'setTouchBar:', bar);
        dispatcher.handlers.set(target, (tag) => {
          const item = actions.get(tag);
          if (active() && item && !item.disabled) {
            if (item.once) actions.delete(tag);
            onAction(item.id, model.revision);
          }
        });
      });
    },
    detach() {
      if (closed) return;
      dispatcher.handlers.delete(target);
      clear();
    },
    close() {
      if (closed) return;
      closed = true;
      dispatcher.handlers.delete(target);
      clear();
      bridge.send(target, 'release');
    },
  };
}
