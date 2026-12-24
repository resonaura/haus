/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/** A letter, and after it the same one with marks. Names in European languages have these. */
const MARKED =
  'aàáâãäåāăą cçćĉċč dď eèéêëēĕėęě gĝğġģ hĥ iìíîïĩīĭį jĵ kķ lĺļľ nñńņň oòóôõöōŏőơ rŕŗř sśŝşšș tţťț uùúûüũūŭůűųư wŵ yýÿŷ zźżž ий ії кќ еёѐ гѓ уў';
const letters: Record<string, string> = {};
for (const row of MARKED.split(' '))
  for (const letter of row.slice(1)) {
    letters[letter] = `${row.charAt(0)}\u0301`;
    letters[letter.toUpperCase()] = `${row.charAt(0).toUpperCase()}\u0301`;
  }

/**
 * Before Chromium 34, and in WebKit of 2014, text cannot be taken apart into letters and marks. The
 * app does it only to compare names without their marks, so which mark it was is not kept.
 */
export const apart = (text: string): string =>
  text.replace(/[^\0-~]/g, (sign) => letters[sign] ?? sign);

if (!('normalize' in String.prototype))
  Object.defineProperty(String.prototype, 'normalize', {
    configurable: true,
    value(this: string, form = 'NFC') {
      return form.endsWith('D') ? apart(String(this)) : String(this);
    },
  });
