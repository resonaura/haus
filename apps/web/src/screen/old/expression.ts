/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/**
 * Expressions that are put together while the app runs ask for the flag `u`, which Chromium 50 has.
 * The ones of this app mean the same without it. Those in the source are changed by the build.
 */
const Native = RegExp;

function knowsUnicode(): boolean {
  try {
    return new Native('.', 'u').test('a');
  } catch {
    return false;
  }
}

function OldRegExp(pattern: string | RegExp, flags?: string): RegExp {
  return new Native(pattern, flags?.replace('u', ''));
}

if (!knowsUnicode()) {
  OldRegExp.prototype = Native.prototype;
  Object.defineProperty(Native.prototype, 'constructor', { value: OldRegExp });
  Object.assign(window, { RegExp: OldRegExp });
}

export {};
