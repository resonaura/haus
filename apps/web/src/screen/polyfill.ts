/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/**
 * What Chromium 85 does not have and this app uses. The build writes newer syntax in an older way,
 * but it adds no functions, so they are here. This file is loaded before everything else.
 */
function add(owner: object, name: string, value: unknown): void {
  if (name in owner) return;
  Object.defineProperty(owner, name, { value, writable: true, configurable: true });
}

function at(this: ArrayLike<unknown>, index: number): unknown {
  const whole = Math.trunc(index) || 0;
  return this[whole < 0 ? this.length + whole : whole];
}

for (const kind of [Array, String, Uint8Array, Uint8ClampedArray, Uint16Array, Float32Array])
  add(kind.prototype, 'at', at);

add(
  Array.prototype,
  'findLast',
  function (
    this: readonly unknown[],
    test: (value: unknown, index: number, all: readonly unknown[]) => boolean,
  ): unknown {
    for (let index = this.length - 1; index >= 0; index--)
      if (test(this[index], index, this)) return this[index];
    return undefined;
  },
);
add(
  Array.prototype,
  'toSorted',
  function (this: readonly unknown[], compare?: (a: unknown, b: unknown) => number): unknown[] {
    return [...this].sort(compare);
  },
);
add(Array.prototype, 'toReversed', function (this: readonly unknown[]): unknown[] {
  return [...this].reverse();
});

add(Object, 'hasOwn', (value: object, name: PropertyKey): boolean =>
  Object.prototype.hasOwnProperty.call(value, name),
);

function copy(value: unknown, seen: Map<object, unknown>): unknown {
  if (typeof value === 'function' || typeof value === 'symbol')
    throw new DOMException('This cannot be copied.', 'DataCloneError');
  if (typeof value !== 'object' || value === null) return value;
  const known = seen.get(value);
  if (known) return known;
  if (value instanceof Date) return new Date(value);
  if (value instanceof Map) {
    const next = new Map<unknown, unknown>();
    seen.set(value, next);
    for (const [key, entry] of value) next.set(copy(key, seen), copy(entry, seen));
    return next;
  }
  if (value instanceof Set) {
    const next = new Set<unknown>();
    seen.set(value, next);
    for (const entry of value) next.add(copy(entry, seen));
    return next;
  }
  if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer)
    throw new DOMException('Bytes are not copied here.', 'DataCloneError');
  const next: object = Array.isArray(value) ? [] : {};
  seen.set(value, next);
  for (const [key, entry] of Object.entries(value)) Reflect.set(next, key, copy(entry, seen));
  return next;
}
add(globalThis, 'structuredClone', (value: unknown): unknown => copy(value, new Map()));

add(AbortSignal, 'timeout', (ms: number): AbortSignal => {
  const abort = new AbortController();
  setTimeout(() => abort.abort(), ms);
  return abort.signal;
});
add(AbortSignal, 'any', (signals: readonly AbortSignal[]): AbortSignal => {
  const abort = new AbortController();
  for (const signal of signals) {
    if (signal.aborted) abort.abort();
    else signal.addEventListener('abort', () => abort.abort(), { once: true });
  }
  return abort.signal;
});

/** Chromium 87 has `inset`. Without it nothing that lies over the page would have a size. */
if (!CSS.supports('inset', '0px'))
  Object.defineProperty(CSSStyleDeclaration.prototype, 'inset', {
    configurable: true,
    set(this: CSSStyleDeclaration, value: string) {
      const sides = value.trim().split(/\s+/);
      const [top = '', right = top, bottom = top, left = right] = sides;
      Object.assign(this, { top, right, bottom, left });
    },
  });
