/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/**
 * `gap` between the parts of a flexible box is of Chromium 84. Before it, this gives the parts
 * margins instead. The number is kept in two properties of columns of text, which every engine
 * reads and which do nothing in a flexible box.
 */
const ACROSS = 'webkitColumnGap';
const DOWN = 'webkitColumnWidth';

type Styles = CSSStyleDeclaration & { [ACROSS]: string; [DOWN]: string };

function hasFlexGap(page: Document): boolean {
  const box = page.createElement('div');
  box.style.cssText = 'display:flex;flex-direction:column;position:absolute;row-gap:1px';
  box.appendChild(page.createElement('div'));
  box.appendChild(page.createElement('div'));
  page.documentElement.appendChild(box);
  const { scrollHeight } = box;
  page.documentElement.removeChild(box);
  return scrollHeight === 1;
}

/** Styles are set by name, so a name that the engine does not know can be caught here. */
function keepGaps(): void {
  const keep = (name: string, places: readonly (typeof ACROSS | typeof DOWN)[]) => {
    Object.defineProperty(CSSStyleDeclaration.prototype, name, {
      configurable: true,
      get(this: Styles) {
        return this[places[0] ?? ACROSS];
      },
      set(this: Styles, value: string) {
        for (const place of places) this[place] = value;
        // A grid had the same thing under another name since Chromium 57.
        if (name === 'gap') this.setProperty('grid-gap', value);
      },
    });
  };
  keep('gap', [ACROSS, DOWN]);
  keep('columnGap', [ACROSS]);
  keep('rowGap', [DOWN]);
}

const set = (
  node: HTMLElement,
  side: 'marginTop' | 'marginLeft' | 'marginRight' | 'marginBottom',
  size: number,
) => {
  const next = size ? `${size}px` : '';
  if (node.style[side] !== next) node.style[side] = next;
};

/** Gives the parts of one box their margins. Doing it twice changes nothing. */
export function spread(box: HTMLElement): void {
  const styles = box.style as Styles;
  const across = parseFloat(styles[ACROSS]) || 0;
  const down = parseFloat(styles[DOWN]) || 0;
  if (!across && !down && !box.hasAttribute('data-gap')) return;
  const { display, flexDirection, flexWrap } = getComputedStyle(box);
  if (!/flex/.test(display)) return;
  if (!box.hasAttribute('data-gap')) box.setAttribute('data-gap', '');
  const wraps = flexWrap !== 'nowrap';
  let first = true;
  for (const part of Array.from(box.children)) {
    if (!(part instanceof HTMLElement)) continue;
    const { position, display: shown } = getComputedStyle(part);
    if (position === 'absolute' || position === 'fixed' || shown === 'none') continue;
    if (wraps) {
      set(part, 'marginRight', across);
      set(part, 'marginBottom', down);
    } else if (flexDirection === 'column') set(part, 'marginTop', first ? 0 : down);
    else set(part, 'marginLeft', first ? 0 : across);
    first = false;
  }
  if (wraps) {
    set(box, 'marginRight', -across);
    set(box, 'marginBottom', -down);
  }
}

export function followGaps(page: Document): void {
  if (hasFlexGap(page)) return;
  keepGaps();
  new MutationObserver((changes) => {
    const boxes = new Set<HTMLElement>();
    const add = (node: Node | null) => {
      if (node instanceof HTMLElement) boxes.add(node);
    };
    for (const { type, target, addedNodes } of changes) {
      add(target);
      if (type === 'attributes') add(target.parentNode);
      for (const node of Array.from(addedNodes)) {
        add(node);
        if (node instanceof HTMLElement)
          for (const inner of Array.from(node.querySelectorAll('*'))) add(inner);
      }
    }
    boxes.forEach(spread);
  }).observe(page, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ['style'],
  });
}

followGaps(document);
