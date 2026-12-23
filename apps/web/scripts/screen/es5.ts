/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { transform } from '@swc/core';
import type { Plugin } from 'vite';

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

/**
 * A whole script in the language of 2009. The compiler has no old way to write classes of letters,
 * so the one that this app has is written out before.
 */
export async function toEs5(script: string): Promise<string> {
  const ranges = lettersAndDigits();
  const plain = script.replace(
    /\/\[\^\\p\{L\}\\p\{N\}\]\+\/gu/g,
    () => `new RegExp(${JSON.stringify(`[^${ranges}]+`)},"g")`,
  );
  // `:focus-within` is of Chromium 60, and an unknown name costs the rule for `:focus` too.
  const { code } = await transform(plain.replace(/, \*:focus-within/g, ''), {
    configFile: false,
    swcrc: false,
    isModule: false,
    minify: true,
    jsc: { parser: { syntax: 'ecmascript' }, target: 'es5' },
  });
  return code;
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
