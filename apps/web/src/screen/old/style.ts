/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { hardShadows } from './shadow.js';
import { followSheets, olderWords, spareValues } from './sheet.js';

/**
 * Sets styles in the words that the engine knows. It asks the engine for each of them, so one that
 * knows today's words gets exactly those. The build lets React set its styles through here.
 */
const sample = document.createElement('div').style;
const names: Record<string, string> = {};

/** `flexDirection`, or `webkitFlexDirection` where only that is known. */
export function nameOf(name: string): string {
  const known = names[name];
  if (known) return known;
  const old = `webkit${name.charAt(0).toUpperCase()}${name.slice(1)}`;
  return (names[name] = !(name in sample) && old in sample ? old : name);
}

function takes(name: 'display', value: string): boolean {
  sample[name] = '';
  sample[name] = value;
  return sample[name] === value;
}
const FLEX = takes('display', 'flex') ? '' : '-webkit-';
const knowsNames = CSS.supports('color', 'var(--haus)');
if (FLEX || !knowsNames)
  followSheets(document, (sheet) => {
    const known = knowsNames ? sheet : spareValues(sheet);
    return FLEX ? olderWords(known) : known;
  });

/**
 * An engine without grids is older than March 2017, and the computer in such a TV is slow. It gets
 * the same picture without what only decorates: nothing glides, and nothing has a soft shadow. The
 * engine is asked and not the year, so a newer one keeps everything.
 */
const isPlain = !takes('display', 'grid');

function valueOf(name: string, value: string): string {
  if (isPlain && name === 'boxShadow' && value) return hardShadows(value);
  if (isPlain && name.startsWith('transition')) return '';
  // Some of these take the thin letters when there are none of exactly this weight.
  if (isPlain && name === 'fontWeight' && Number(value) >= 600) return 'bold';
  if (name === 'display' && /^(inline-)?flex$/.test(value)) return FLEX + value;
  // A list with one unknown name is dropped as a whole.
  if (name.startsWith('transition') && nameOf('transform') !== 'transform')
    return value.replace(/(^|[\s,])transform\b/g, '$1-webkit-transform');
  return value;
}

/** Whether the space between the parts of a flexible box is left to `gap.ts`. */
export const lacksGap = ((): boolean => {
  const box = document.createElement('div');
  box.style.cssText = 'display:flex;flex-direction:column;position:absolute;row-gap:1px';
  box.appendChild(document.createElement('div'));
  box.appendChild(document.createElement('div'));
  document.documentElement.appendChild(box);
  const { scrollHeight } = box;
  document.documentElement.removeChild(box);
  return scrollHeight !== 1;
})();

/**
 * The number is kept in two CSS counters that nothing shows. Every engine reads them, and they
 * change no picture. The properties of columns look apter, but before 2015 they hide the box.
 */
export const ACROSS = 'counterReset';
export const DOWN = 'counterIncrement';
const count = (size: string): string => size && `gap ${Math.round(parseFloat(size) * 100)}`;

/** A plain assignment. The stand-in for `Reflect.set` would put a value over the engine's setter. */
const assign = (style: object, name: string, value: string): void => {
  (style as Record<string, string>)[name] = value;
};

export function setStyle(style: CSSStyleDeclaration, name: string, value: string): void {
  if (lacksGap && (name === 'gap' || name === 'columnGap' || name === 'rowGap')) {
    if (name !== 'rowGap') assign(style, ACROSS, count(value));
    if (name !== 'columnGap') assign(style, DOWN, count(value));
    // A grid had the same thing under another name since Chromium 57.
    if (name === 'gap') style.setProperty('grid-gap', value);
    return;
  }
  assign(style, nameOf(name), valueOf(name, value));
}

Object.assign(window, { hausStyle: setStyle });
