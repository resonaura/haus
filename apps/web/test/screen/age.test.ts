/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { newerSelectors, newerSyntax } from '../../scripts/screen/age.js';
import { plainExpressions, toEs5 } from '../../scripts/screen/es5.js';
import { dropHiddenNames } from '../../scripts/screen/names.js';
import { lineEnds } from '../../src/screen/old/lines.js';
import { apart } from '../../src/screen/old/text.js';
import { OldCollator, OldDateTimeFormat, OldNumberFormat } from '../../src/screen/old/intl.js';
import { olderWords, spareValues } from '../../src/screen/old/sheet.js';
import { hardShadows } from '../../src/screen/old/shadow.js';

describe('lines of a box without gap', () => {
  it('leaves no space after the last part, so as many fit as with gap', () => {
    // Five cards of 324 with four spaces of 26 are 1724 wide.
    expect(lineEnds(Array(7).fill(324), 1728, 26)).toEqual([4, 6]);
    expect(lineEnds(Array(7).fill(324), 1723, 26)).toEqual([3, 6]);
    expect(lineEnds([], 100, 10)).toEqual([]);
  });
});

describe('the build for older TVs', () => {
  it('finds what stops a script or drops a style', () => {
    expect(newerSyntax('var a = 1;')).toBeUndefined();
    expect(newerSyntax('const a = () => 1;')).toBeTruthy();
    expect(newerSelectors('"*:focus, *:focus-within { a: b }"')).toEqual([
      '*:focus, *:focus-within',
    ]);
    expect(newerSelectors('"a:focus-visible { b: c }"')).toEqual([]);
    // The compiler leaves such things, and they are no selectors.
    expect(newerSelectors('switch(a){case 5:is(t);var r={}}')).toEqual([]);
  });

  it('drops the names of functions that an old WebKit refuses, and no others', () => {
    expect(dropHiddenNames('a(function n(n){return n});b(function n(m){return n(m)})')).toBe(
      'a(function (n){return n});b(function n(m){return n(m)})',
    );
    expect(dropHiddenNames('function n(n){}')).toBe('function n(n){}');
  });

  it('can be driven by a script that PhantomJS reads', () => {
    const driver = new URL('../../scripts/screen/phantom.js', import.meta.url);
    expect(newerSyntax(readFileSync(driver, 'utf8'))).toBeUndefined();
  });

  it('writes regular expressions without the flag that old browsers refuse', () => {
    expect(plainExpressions('a = /^x(лампа)$/iu; b = c / d / u;')).toBe(
      'a = /^x(лампа)$/i; b = c / d / u;',
    );
    expect(() => plainExpressions('a = /\\p{Lu}/u')).toThrow('no old way');
    const half = plainExpressions('/[\\uD800-\\uDFFF]/u').slice(1, -1);
    for (const [text, found] of [
      ['a💡b', false],
      ['a\uD83D', true],
      ['\uDCA1b', true],
    ] as const)
      expect(new RegExp(half).test(text)).toBe(found);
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

describe('Intl for a WebKit without it', () => {
  it('writes times, days and numbers as the engines of today do', () => {
    const when = new Date(2026, 11, 3, 8, 5, 9);
    for (const options of [
      { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' },
      { month: 'short', day: 'numeric' },
      { month: 'short', day: 'numeric', year: 'numeric' },
      { weekday: 'long', month: 'short', day: 'numeric' },
    ] as const)
      expect(new OldDateTimeFormat('en', options).format(when)).toBe(
        new Intl.DateTimeFormat('en', options).format(when),
      );
    for (const value of [21.456, 1234567.5, -0.04, 7])
      for (const options of [{ maximumFractionDigits: 1, useGrouping: false }, {}])
        expect(Number(new OldNumberFormat('en', options).format(value).replace(/,/g, ''))).toBe(
          // Theirs keeps the sign of a zero, which nobody wants to read.
          Number(new Intl.NumberFormat('en', options).format(value).replace(/,/g, '')) + 0,
        );
    expect(new OldNumberFormat().format(1234567.5)).toBe('1,234,567.5');
  });

  it('sorts names as the engines of today do', () => {
    const names = [
      'Lamp 10',
      'lamp 2',
      'Küche',
      'Kuche 1',
      'Bath',
      'attic',
      'Lamp',
      '10',
      '9a',
      '',
    ];
    const options = { numeric: true, sensitivity: 'base' } as const;
    expect([...names].sort(new OldCollator('en', options).compare)).toEqual(
      [...names].sort(new Intl.Collator('en', options).compare),
    );
  });
});

describe('sheets in the words of 2013', () => {
  it('have flexible boxes again, and nothing else is touched', () => {
    const sheet =
      '.a{display: flex;flex-direction: column} .flex{display:inline-flex; order:1; border:0}';
    const older = olderWords(sheet);
    expect(older).toBe(
      '.a{display: -webkit-flex;-webkit-flex-direction: column} .flex{display:-webkit-inline-flex; -webkit-order:1; border:0}',
    );
    expect(olderWords(older)).toBe(older);
  });

  it('say the spare value where names are not known', () => {
    expect(
      spareValues('html{background:var(--kgx-bg,#0e0e10);color:var(--c, rgba(1, 2, 3, 0.5))}'),
    ).toBe('html{background:#0e0e10;color:rgba(1, 2, 3, 0.5)}');
    expect(spareValues('a{color:var(--c)}')).toBe('a{color:var(--c)}');
  });
});

describe('letters with marks', () => {
  it('come apart as the engines of today do it, once the marks are gone', () => {
    const plain = (text: string) => text.replace(/[\u0300-\u036f]/g, '');
    for (const name of ['Küche', 'Séjour', 'Łazienka', 'Вітальня їжа', 'Детский уголок', 'Őr'])
      expect(plain(apart(name))).toBe(plain(name.normalize('NFKD')));
  });
});

describe('the plain look', () => {
  it('keeps the rings of the focus and gives up soft shadows', () => {
    expect(
      hardShadows('0 0 0 4px rgb(0, 0, 0), 0 0 0 9px #fff, 0px 12px 56px rgba(0, 0, 0, 0.5)'),
    ).toBe('0 0 0 4px rgb(0, 0, 0), 0 0 0 9px #fff');
    expect(hardShadows('rgba(0, 0, 0, 0.5) 0px 12px 56px 0px')).toBe('none');
    expect(hardShadows('none')).toBe('none');
  });
});
