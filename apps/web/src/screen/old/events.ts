/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/** Before Chromium 51 a key event has a number and no name, also when the page makes it itself. */
const NAMES: Readonly<Record<number, string>> = {
  8: 'Backspace',
  9: 'Tab',
  13: 'Enter',
  27: 'Escape',
  32: ' ',
  37: 'ArrowLeft',
  38: 'ArrowUp',
  39: 'ArrowRight',
  40: 'ArrowDown',
};

/** A key event with a name of its own. It is no real key, so it has no number either. */
function namedKeyEvent(type: string, init: KeyboardEventInit = {}): Event {
  const event = document.createEvent('KeyboardEvent');
  event.initEvent(type, init.bubbles ?? false, init.cancelable ?? false);
  const { key = '', code = '', repeat = false, shiftKey = false, ctrlKey = false } = init;
  const parts = { key, code, repeat, shiftKey, ctrlKey, altKey: false, metaKey: false, keyCode: 0 };
  // An old WebKit lets nobody define again what is as it should be.
  for (const [name, value] of Object.entries(parts))
    if (Reflect.get(event, name) !== value) Object.defineProperty(event, name, { value });
  return event;
}

if (!('key' in KeyboardEvent.prototype)) {
  Object.defineProperty(KeyboardEvent.prototype, 'key', {
    configurable: true,
    get(this: KeyboardEvent) {
      return NAMES[this.keyCode] ?? 'Unidentified';
    },
  });
  namedKeyEvent.prototype = KeyboardEvent.prototype;
  Object.assign(window, { KeyboardEvent: namedKeyEvent });
}

/** Before Chromium 60 the list of controllers cannot be walked through. */
const pads: unknown = Reflect.get(navigator, 'getGamepads');
if (typeof pads === 'function')
  Object.defineProperty(navigator, 'getGamepads', {
    configurable: true,
    value: () => Array.from(pads.call(navigator)),
  });

/** Before Chromium 49 an object in the third place means "on the way down". */
function readsOptions(): boolean {
  let read = false;
  const options = Object.defineProperty({}, 'capture', {
    get() {
      read = true;
      return false;
    },
  });
  window.addEventListener('haus-options', () => undefined, options);
  return read;
}
/** What has the function itself: `EventTarget`, or each kind of thing where that is not known. */
function ownerOf(start: object): object | undefined {
  let owner: object | null = start;
  while (owner && !Object.prototype.hasOwnProperty.call(owner, 'addEventListener'))
    owner = Object.getPrototypeOf(owner);
  return owner ?? undefined;
}

const down = (options: unknown): boolean =>
  typeof options === 'object' && options !== null
    ? Boolean(Reflect.get(options, 'capture'))
    : Boolean(options);

function readOptions(owner: Pick<EventTarget, 'addEventListener' | 'removeEventListener'>): void {
  const { addEventListener, removeEventListener } = owner;
  owner.addEventListener = function (type, listener, options) {
    const once = typeof options === 'object' && options.once;
    if (!once || typeof listener !== 'function')
      return addEventListener.call(this, type, listener, down(options));
    const first = (event: Event) => {
      removeEventListener.call(this, type, first, down(options));
      listener.call(this, event);
    };
    return addEventListener.call(this, type, first, down(options));
  };
  owner.removeEventListener = function (type, listener, options) {
    removeEventListener.call(this, type, listener, down(options));
  };
}

const isTarget = (value: object | undefined): value is EventTarget =>
  value !== undefined && 'addEventListener' in value && 'removeEventListener' in value;
if (!readsOptions())
  new Set([window, Node.prototype, WebSocket.prototype].map(ownerOf)).forEach((owner) => {
    if (isTarget(owner)) readOptions(owner);
  });

/** Before Chromium 32 no key says that it is held. One that goes down twice without going up is. */
if (!('repeat' in KeyboardEvent.prototype)) {
  const held = new Set<number>();
  const follow = (event: KeyboardEvent) => {
    // An event that the page made says it itself.
    if (Object.prototype.hasOwnProperty.call(event, 'repeat')) return;
    Object.defineProperty(event, 'repeat', { value: held.has(event.keyCode) });
    held.add(event.keyCode);
  };
  window.addEventListener('keydown', follow, true);
  window.addEventListener('keyup', ({ keyCode }) => void held.delete(keyCode), true);
  window.addEventListener('blur', () => held.clear());
}

export {};
