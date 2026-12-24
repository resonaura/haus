/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/**
 * This comes before all other stand-ins, because they ask it. So it can use none of them.
 * Chromium 28 has `CSS.supports`, and WebKit of 2013 and 2014 has no `CSS` at all.
 */
if (!('CSS' in window)) Object.defineProperty(window, 'CSS', { value: {} });
if (!('supports' in CSS)) {
  const { style } = document.createElement('div');
  const supports = (name: string, value?: string): boolean => {
    // A whole condition is not read. The answer is no, which leads to the simpler way.
    if (value === undefined) return false;
    style.cssText = '';
    style.setProperty(name, value);
    return style.length > 0;
  };
  Object.defineProperty(CSS, 'supports', { value: supports });
}

export {};
