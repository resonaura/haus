/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { nameOf, setStyle } from './style.js';

/** What is laid out in a box, and not over it. */
export function partsOf(box: Element): (HTMLElement | SVGElement)[] {
  const parts: (HTMLElement | SVGElement)[] = [];
  for (const part of Array.from(box.children)) {
    if (!(part instanceof HTMLElement || part instanceof SVGElement)) continue;
    const { position, display } = getComputedStyle(part);
    if (position !== 'absolute' && position !== 'fixed' && display !== 'none') parts.push(part);
  }
  return parts;
}

export const computed = (node: Element, name: string): string =>
  String(Reflect.get(getComputedStyle(node), nameOf(name)));

/** Where the last part is in a button of 100 by 100 px that has these styles. */
function place(styles: Readonly<Record<string, string>>, count: number): { x: number; y: number } {
  const button = document.createElement('button');
  button.style.cssText = 'position:absolute;width:100px;height:100px;padding:0;border:0';
  setStyle(button.style, 'display', 'flex');
  for (const name of Object.keys(styles)) setStyle(button.style, name, styles[name] ?? '');
  let last: HTMLElement = button;
  for (let index = 0; index < count; index++) {
    last = button.appendChild(document.createElement('div'));
    // The part may be stretched, and then only what is in it tells where it is seen.
    last.appendChild(document.createElement('div')).style.cssText = 'width:10px;height:10px';
  }
  document.documentElement.appendChild(button);
  const inner = last.firstElementChild ?? last;
  const [own, box] = [inner.getBoundingClientRect(), button.getBoundingClientRect()];
  document.documentElement.removeChild(button);
  return { x: own.left - box.left, y: own.top - box.top };
}

/**
 * A button became a flexible box in Chromium of 2014 and in Safari 11, and Chromium 34 has only
 * the half of it: parts go from edge to edge, and nothing is centered. The engine is tried.
 */
const spreads = place({ flexDirection: 'column', justifyContent: 'space-between' }, 2).y > 80;
const centers = ['row', 'column'].every((flexDirection) => {
  const { x, y } = place({ flexDirection, alignItems: 'center', justifyContent: 'center' }, 1);
  return Math.abs(x - 45) < 2 && Math.abs(y - 45) < 2;
});

/** Moves a part up or down to the middle. A button does that itself, but not in every engine. */
function level(button: HTMLElement, part: HTMLElement | SVGElement): void {
  const [box, own] = [button.getBoundingClientRect(), part.getBoundingClientRect()];
  // The button with the focus is drawn larger, and lengths in styles are not.
  const drawn = box.height / button.offsetHeight || 1;
  const away = (box.top + box.bottom - own.top - own.bottom) / 2 / drawn;
  if (Math.abs(away) < 1) return;
  // Never further than its button is high, or a part that cannot be moved would be moved forever.
  const most = button.offsetHeight / 2;
  const next = Math.round((parseFloat(part.style.top) || 0) + away);
  const top = `${Math.max(-most, Math.min(most, next))}px`;
  if (part.style.top === top) return;
  part.style.position = 'relative';
  part.style.top = top;
}

/** Puts the parts of a button where its styles say, in the two ways that the TV view has. */
export function arrange(button: HTMLElement): void {
  if (spreads && centers) return;
  const isLine = button.hasAttribute('data-line');
  if (!isLine && !/flex/.test(getComputedStyle(button).display)) return;
  const parts = partsOf(button);
  const isColumn = computed(button, 'flexDirection') === 'column';
  const along = computed(button, 'justifyContent');
  const across = computed(button, 'alignItems');
  if (isColumn && parts.length > 1) {
    if (spreads || along !== 'space-between') return;
    // One that shrank would be measured as small as it is, and stay so.
    for (const part of parts)
      if (computed(part, 'flexShrink') !== '0') setStyle(part.style, 'flexShrink', '0');
    // Without height the next margin would go through it, and out of the button.
    const [first] = parts;
    if (first instanceof HTMLElement && !first.offsetHeight) first.style.paddingTop = '1px';
    const own = getComputedStyle(button);
    let free = button.clientHeight - parseFloat(own.paddingTop) - parseFloat(own.paddingBottom);
    for (const part of parts) free -= part instanceof HTMLElement ? part.offsetHeight : 0;
    const space = `${Math.max(0, Math.floor(free / (parts.length - 1)))}px`;
    for (const part of parts.slice(1))
      if (part.style.marginTop !== space) part.style.marginTop = space;
    return;
  }
  if (centers) return;
  // A button centers a line of text from top to bottom, so its parts become one. In a flexible box
  // they could not, so it stops being that. This is done once: every style that is set, even to
  // what it was, would call the observer again.
  if (!isLine) {
    button.setAttribute('data-line', '');
    button.style.display = 'block';
    if ((isColumn ? across : along) === 'center') button.style.textAlign = 'center';
  }
  for (const part of parts) {
    if (/inline/.test(part.style.display)) continue;
    const flexible = /flex/.test(getComputedStyle(part).display);
    setStyle(part.style, 'display', flexible ? 'inline-flex' : 'inline-block');
    part.style.verticalAlign = 'middle';
  }
  if ((isColumn ? along : across) === 'center') for (const part of parts) level(button, part);
}
