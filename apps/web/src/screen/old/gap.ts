/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { lineEnds } from './lines.js';
import { ACROSS, DOWN, lacksGap, nameOf } from './style.js';

/**
 * `gap` between the parts of a flexible box is of Chromium 84. Before it, this gives the parts
 * margins instead. `style.ts` keeps the number.
 */
type Styles = CSSStyleDeclaration & { [ACROSS]: string; [DOWN]: string };

const computed = (node: Element, name: string): string =>
  String(Reflect.get(getComputedStyle(node), nameOf(name)));

const set = (
  node: HTMLElement,
  side: 'marginTop' | 'marginLeft' | 'marginRight' | 'marginBottom',
  size: number,
) => {
  const next = size ? `${size}px` : '';
  if (node.style[side] !== next) node.style[side] = next;
};

/** What is laid out in a box, and not over it. */
function partsOf(box: HTMLElement): HTMLElement[] {
  const parts: HTMLElement[] = [];
  for (const part of Array.from(box.children)) {
    if (!(part instanceof HTMLElement)) continue;
    const { position, display } = getComputedStyle(part);
    if (position !== 'absolute' && position !== 'fixed' && display !== 'none') parts.push(part);
  }
  return parts;
}

/** Gives the parts of one box their margins. Doing it twice changes nothing. */
export function spread(box: HTMLElement): void {
  const styles = box.style as Styles;
  const across = parseFloat(styles[ACROSS]) || 0;
  const down = parseFloat(styles[DOWN]) || 0;
  if (!across && !down && !box.hasAttribute('data-gap')) return;
  const own = getComputedStyle(box);
  if (!/flex/.test(own.display)) return;
  if (!box.hasAttribute('data-gap')) box.setAttribute('data-gap', '');
  const parts = partsOf(box);
  if (computed(box, 'flexWrap') === 'nowrap') {
    const side = computed(box, 'flexDirection') === 'column' ? 'marginTop' : 'marginLeft';
    const size = side === 'marginTop' ? down : across;
    parts.forEach((part, index) => set(part, side, index ? size : 0));
    return;
  }
  const room = box.clientWidth - parseFloat(own.paddingLeft) - parseFloat(own.paddingRight);
  const ends = lineEnds(
    parts.map((part) => part.offsetWidth),
    room,
    across,
  );
  const lastLine = ends[ends.length - 2] ?? -1;
  parts.forEach((part, index) => {
    set(part, 'marginRight', ends.indexOf(index) < 0 ? across : 0);
    set(part, 'marginBottom', index > lastLine ? 0 : down);
  });
}

export function followGaps(page: Document): void {
  if (!lacksGap) return;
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
