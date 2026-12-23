/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { describe, expect, it } from 'vitest';
import { plainSelectors, plainStyles } from '../../scripts/screen/css.js';

describe('styles for a browser without :where()', () => {
  it('writes every selector on its own', () => {
    expect(plainSelectors(":where(button, [role='button'])")).toEqual([
      'button',
      "[role='button']",
    ]);
    expect(plainSelectors(':where(pre) :where(code, kbd)')).toEqual(['pre code', 'pre kbd']);
    expect(plainSelectors(":where(input[type='a'])::x, :where(b)")).toEqual([
      "input[type='a']::x",
      'b',
    ]);
  });

  it('leaves out what :where() ignores and what Chromium 85 does not know', () => {
    expect(plainSelectors(':where(*, *::before)')).toEqual(['*']);
    expect(plainSelectors(':where(*:focus, *:focus-visible)')).toEqual(['*:focus']);
    expect(plainStyles(':where(a::x) { top: 0; }')).toBe(':not(*) { top: 0; }');
  });

  it('splits :not() into single tests', () => {
    expect(
      plainSelectors(":where(div):not([hidden]:not([hidden='until-found']), [a='b'])"),
    ).toEqual(["div:not([hidden]):not([a='b'])"]);
  });

  it('changes only the selectors of a script', () => {
    expect(plainStyles("const a = ':where(a) { top: 0 }'; // `:where(...)`")).toBe(
      "const a = 'a { top: 0 }'; // `:where(...)`",
    );
  });
});
