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

/** A button became a flexible box in Chromium of 2014 and in Safari 11. The engine is tried. */
const bends = ((): boolean => {
  const button = document.createElement('button');
  button.style.cssText = 'position:absolute;height:100px;padding:0;border:0';
  setStyle(button.style, 'display', 'flex');
  setStyle(button.style, 'flexDirection', 'column');
  setStyle(button.style, 'justifyContent', 'space-between');
  const parts = [document.createElement('div'), document.createElement('div')] as const;
  for (const part of parts) {
    part.style.height = '10px';
    button.appendChild(part);
  }
  document.documentElement.appendChild(button);
  const away = parts[1].getBoundingClientRect().top - parts[0].getBoundingClientRect().top;
  document.documentElement.removeChild(button);
  return away > 50;
})();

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
  if (bends) return;
  const isLine = button.hasAttribute('data-line');
  if (!isLine && !/flex/.test(getComputedStyle(button).display)) return;
  const parts = partsOf(button);
  const justify = computed(button, 'justifyContent');
  if (computed(button, 'flexDirection') === 'column') {
    if (justify !== 'space-between' || parts.length < 2) return;
    const own = getComputedStyle(button);
    let free = button.clientHeight - parseFloat(own.paddingTop) - parseFloat(own.paddingBottom);
    for (const part of parts) free -= part instanceof HTMLElement ? part.offsetHeight : 0;
    const space = `${Math.max(0, Math.floor(free / (parts.length - 1)))}px`;
    for (const part of parts.slice(1))
      if (part.style.marginTop !== space) part.style.marginTop = space;
    return;
  }
  // A button centers a line of text from top to bottom, so its parts become one. In a flexible box
  // they could not, so it stops being that. This is done once: every style that is set, even to
  // what it was, would call the observer again.
  if (!isLine) {
    button.setAttribute('data-line', '');
    button.style.display = 'block';
    if (justify === 'center') button.style.textAlign = 'center';
  }
  for (const part of parts) {
    if (/inline/.test(part.style.display)) continue;
    const flexible = /flex/.test(getComputedStyle(part).display);
    setStyle(part.style, 'display', flexible ? 'inline-flex' : 'inline-block');
    part.style.verticalAlign = 'middle';
  }
  if (computed(button, 'alignItems') === 'center') for (const part of parts) level(button, part);
}
