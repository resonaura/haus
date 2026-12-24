/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { transform } from '@swc/core';
import { parse } from 'acorn';
import type { Plugin } from 'vite';
import { dropHiddenNames } from './names.ts';

/** All letters and digits as plain ranges, which is what `\p{L}\p{N}` means. */
function lettersAndDigits(): string {
  const hex = (code: number) => `\\u${code.toString(16).padStart(4, '0')}`;
  const one = /[\p{L}\p{N}]/u;
  let ranges = '';
  let from = -1;
  for (let code = 0; code <= 0x10000; code++) {
    // Half of a pair stands for a letter outside of the first plane, as most of those are.
    const is =
      code < 0x10000 && ((code >= 0xd800 && code < 0xe000) || one.test(String.fromCharCode(code)));
    if (is && from < 0) from = code;
    else if (!is && from >= 0) {
      ranges += from === code - 1 ? hex(from) : `${hex(from)}-${hex(code - 1)}`;
      from = -1;
    }
  }
  return ranges;
}

/** The two that need more than their flag taken away: half a letter, and all but letters and digits. */
const BY_HAND: Readonly<Record<string, () => string>> = {
  '[\\uD800-\\uDFFF]': () =>
    '[\\uD800-\\uDBFF](?![\\uDC00-\\uDFFF])|(?:[^\\uD800-\\uDBFF]|^)[\\uDC00-\\uDFFF]',
  '[^\\p{L}\\p{N}]+': () => `[^${lettersAndDigits()}]+`,
};

/** Regular expressions without the flag `u`, which is of Chromium 50 and stops the script before it. */
export function plainExpressions(script: string): string {
  let plain = '';
  let from = 0;
  parse(script, {
    ecmaVersion: 'latest',
    onToken: ({ type, value, start, end }) => {
      if (type.label !== 'regexp') return;
      const { pattern, flags }: { pattern: string; flags: string } = Object(value);
      if (!flags.includes('u')) return;
      const known = BY_HAND[pattern];
      if (!known && /\\[pP]\{|\\u\{/.test(pattern))
        throw new Error(`/${pattern}/${flags} has no old way of writing yet.`);
      plain += `${script.slice(from, start)}/${known ? known() : pattern}/${flags.replace('u', '')}`;
      from = end;
    },
  });
  return plain + script.slice(from);
}

/** A whole script in the language of 2009. */
export async function toEs5(script: string): Promise<string> {
  // `:focus-within` is of Chromium 60, and an unknown name costs the rule for `:focus` too.
  const plain = plainExpressions(script).replace(/, \*:focus-within/g, '');
  const { code } = await transform(plain, {
    configFile: false,
    swcrc: false,
    isModule: false,
    minify: true,
    jsc: { parser: { syntax: 'ecmascript' }, target: 'es5' },
  });
  return dropHiddenNames(code);
}

/** The last step, after everything that could write newer syntax. */
export const es5 = (): Plugin => ({
  name: 'haus-es5',
  enforce: 'post',
  async generateBundle(_options, bundle) {
    for (const file of Object.values(bundle))
      if (file.type === 'chunk') file.code = await toEs5(file.code);
  },
});
