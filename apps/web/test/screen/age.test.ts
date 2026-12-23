/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { describe, expect, it } from 'vitest';
import { newerSelectors, newerSyntax } from '../../scripts/screen/age.js';
import { toEs5 } from '../../scripts/screen/es5.js';

describe('the build for older TVs', () => {
  it('finds what stops a script or drops a style', () => {
    expect(newerSyntax('var a = 1;')).toBeUndefined();
    expect(newerSyntax('const a = () => 1;')).toBeTruthy();
    expect(newerSelectors('"*:focus, *:focus-within { a: b }"')).toEqual([':focus-within']);
    // The compiler leaves such things, and they are no selectors.
    expect(newerSelectors('switch(a){case 5:is(t);var r={}}')).toEqual([]);
  });

  it('brings new syntax down, with letters of every language', async () => {
    const script = await toEs5(
      'var words = (text) => text.replace(/[^\\p{L}\\p{N}]+/gu, "-"); globalThis.found = words("Küche 2, Кухня!");',
    );
    expect(newerSyntax(script)).toBeUndefined();
    const scope: { found?: string } = {};
    new Function('globalThis', script)(scope);
    expect(scope.found).toBe('Küche-2-Кухня-');
  });
});
