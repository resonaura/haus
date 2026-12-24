/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/** Functions of the page that came to Chromium between 26 and 85 and that this app uses. */
function add(owner: object, name: string, value: unknown): void {
  if (name in owner) return;
  Object.defineProperty(owner, name, { value, writable: true, configurable: true });
}

function gather(parts: readonly (Node | string)[]): DocumentFragment {
  const all = document.createDocumentFragment();
  for (const part of parts)
    all.appendChild(typeof part === 'string' ? document.createTextNode(part) : part);
  return all;
}

for (const owner of [Element.prototype, Document.prototype, DocumentFragment.prototype]) {
  add(owner, 'append', function (this: Node, ...parts: (Node | string)[]) {
    this.appendChild(gather(parts));
  });
  add(owner, 'prepend', function (this: Node, ...parts: (Node | string)[]) {
    this.insertBefore(gather(parts), this.firstChild);
  });
  add(owner, 'replaceChildren', function (this: Node, ...parts: (Node | string)[]) {
    while (this.lastChild) this.removeChild(this.lastChild);
    this.appendChild(gather(parts));
  });
}
add(Element.prototype, 'matches', Reflect.get(Element.prototype, 'webkitMatchesSelector'));
add(Element.prototype, 'remove', function (this: Element) {
  this.parentNode?.removeChild(this);
});
add(Element.prototype, 'closest', function (this: Element, selector: string): Element | null {
  if (this.matches(selector)) return this;
  return this.parentElement ? this.parentElement.closest(selector) : null;
});
add(Element.prototype, 'getAttributeNames', function (this: Element): string[] {
  return Array.from(this.attributes, ({ name }) => name);
});
add(Element.prototype, 'toggleAttribute', function (this: Element, name: string, on?: boolean) {
  const next = on ?? !this.hasAttribute(name);
  if (next) this.setAttribute(name, '');
  else this.removeAttribute(name);
  return next;
});
add(Node.prototype, 'getRootNode', function (this: Node): Node {
  return this.parentNode ? this.parentNode.getRootNode() : this;
});
if (!('isConnected' in Node.prototype))
  Object.defineProperty(Node.prototype, 'isConnected', {
    configurable: true,
    get(this: Node) {
      return document.documentElement.contains(this);
    },
  });

/** A box had only its sides before Chromium 61, and the focus asks for `x` and `y`. */
const box: object = Object.getPrototypeOf(document.documentElement.getBoundingClientRect());
for (const [name, side] of [
  ['x', 'left'],
  ['y', 'top'],
] as const)
  if (!(name in box))
    Object.defineProperty(box, name, {
      configurable: true,
      get(this: DOMRect) {
        return this[side];
      },
    });

/** Before Chromium 83 a button lets its parts be as wide as their text. `gap.ts` does the rest. */
const narrow = document.createElement('style');
narrow.textContent = 'button > *, button span { max-width: 100%; }';
document.head.appendChild(narrow);

if (!('MutationObserver' in window))
  Object.assign(window, { MutationObserver: Reflect.get(window, 'WebKitMutationObserver') });

/** Moves what scrolls around the element, so that it is in the middle, or only just in sight. */
function bring(node: Element, centered: boolean): void {
  for (let around = node.parentElement; around; around = around.parentElement) {
    const { overflowX, overflowY } = getComputedStyle(around);
    const box = around.getBoundingClientRect();
    const it = node.getBoundingClientRect();
    const away = (from: number, to: number, start: number, end: number) =>
      centered
        ? (from + to) / 2 - (start + end) / 2
        : from < start
          ? from - start
          : Math.max(0, to - end);
    if (/auto|scroll/.test(overflowY))
      around.scrollTop += away(it.top, it.bottom, box.top, box.bottom);
    if (/auto|scroll/.test(overflowX))
      around.scrollLeft += away(it.left, it.right, box.left, box.right);
  }
}
// Before Chromium 61 the choice of a place is read as "to the top".
if (!('scrollBehavior' in document.documentElement.style))
  Element.prototype.scrollIntoView = function (where?: boolean | ScrollIntoViewOptions) {
    bring(this, typeof where === 'object' && where.block === 'center');
  };

add(CSS, 'escape', (text: string): string => text.replace(/[^\w-]/g, (sign) => `\\${sign}`));

/** Looks at the sizes again when the page or the window changes, which is when they change here. */
class OldResizeObserver {
  private static readonly all = new Set<OldResizeObserver>();
  private static waiting = false;
  private readonly seen = new Map<Element, string>();

  constructor(private readonly tell: (entries: readonly object[], observer: unknown) => void) {}

  static look(): void {
    if (OldResizeObserver.waiting) return;
    OldResizeObserver.waiting = true;
    requestAnimationFrame(() => {
      OldResizeObserver.waiting = false;
      for (const observer of OldResizeObserver.all) observer.check();
    });
  }

  private check(): void {
    const changed: object[] = [];
    for (const [target, before] of this.seen) {
      const { width, height } = target.getBoundingClientRect();
      const now = `${width} ${height}`;
      if (now === before) continue;
      this.seen.set(target, now);
      const size = [{ inlineSize: width, blockSize: height }];
      const contentRect = {
        x: 0,
        y: 0,
        left: 0,
        top: 0,
        right: width,
        bottom: height,
        width,
        height,
      };
      changed.push({ target, contentRect, borderBoxSize: size, contentBoxSize: size });
    }
    if (changed.length) this.tell(changed, this);
  }

  observe(target: Element): void {
    this.seen.set(target, '');
    OldResizeObserver.all.add(this);
    OldResizeObserver.look();
  }

  unobserve(target: Element): void {
    this.seen.delete(target);
  }

  disconnect(): void {
    this.seen.clear();
    OldResizeObserver.all.delete(this);
  }
}
const missing = (name: string): boolean => !(name in window);

/** Text as bytes, which came with Chromium 38. */
class OldTextEncoder {
  readonly encoding = 'utf-8';

  encode(text = ''): Uint8Array {
    const bytes = encodeURIComponent(text).match(/%..|./g) ?? [];
    return Uint8Array.from(bytes, (byte) =>
      byte.length > 1 ? parseInt(byte.slice(1), 16) : byte.charCodeAt(0),
    );
  }
}
if (missing('TextEncoder')) Object.assign(window, { TextEncoder: OldTextEncoder });

if (missing('ResizeObserver')) {
  Object.assign(window, { ResizeObserver: OldResizeObserver });
  window.addEventListener('resize', OldResizeObserver.look);
  new MutationObserver(OldResizeObserver.look).observe(document, {
    subtree: true,
    childList: true,
    attributes: true,
    characterData: true,
  });
}

export {};
