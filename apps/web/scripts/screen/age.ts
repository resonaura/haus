/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/** Checks that the build for older TVs has nothing that stops its script or drops its styles. */
import { readFile, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parse } from 'acorn';
import { OLD_BUDGET } from './check.ts';
import { hiddenNames } from './names.ts';

const MOST_BYTES = OLD_BUDGET.scriptBytes;

/** What a browser that knows only ES5 cannot read, or nothing. One word of it stops the whole page. */
export function newerSyntax(script: string): string | undefined {
  try {
    parse(script, { ecmaVersion: 5 });
    return undefined;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/** Selectors in the text of a script whose unknown name costs a rule that others need too. */
export const newerSelectors = (script: string): string[] => [
  ...new Set([
    ...(script.match(/:(where|is|has)\((?=[^{}`;]*\{)/g) ?? []),
    // On its own such a rule is lost alone. In a list it takes the others along.
    ...(script.match(/[^{}`;"']*:focus-(within|visible)[^{}`;"']*\{/g) ?? [])
      .filter((rule) => rule.includes(','))
      .map((rule) => rule.slice(0, -1).trim()),
  ]),
];

if (process.argv[1] === import.meta.filename) {
  const dist = resolve(import.meta.dirname, '../../dist');
  const errors: string[] = [];
  const names = (await readdir(join(dist, 'tv-old/assets'))).filter((name) => name.endsWith('.js'));
  if (!names.length) errors.push('There is no build for older TVs.');
  for (const name of [...names.map((name) => `tv-old/assets/${name}`), 'tv.js']) {
    const script = await readFile(join(dist, name), 'utf8');
    console.log(`${name}: ${script.length} of ${MOST_BYTES} bytes`);
    if (script.length > MOST_BYTES) errors.push(`${name} is too big`);
    const syntax = newerSyntax(script);
    if (syntax) errors.push(`${name} is not ES5: ${syntax}`);
    const hidden = hiddenNames(script).length;
    if (hidden) errors.push(`${name} has ${hidden} functions that an old WebKit refuses`);
    for (const selector of newerSelectors(script)) errors.push(`${name} has ${selector}`);
  }
  for (const error of errors) console.error(error);
  console.log(errors.length ? 'FAIL' : 'PASS');
  process.exitCode = errors.length ? 1 : 0;
}
