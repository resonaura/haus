/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/** Splits at commas that are in no brackets. */
function members(list: string): string[] {
  const found: string[] = [];
  let depth = 0;
  let from = 0;
  for (let index = 0; index < list.length; index++) {
    const sign = list[index];
    if (sign === '(' || sign === '[') depth++;
    else if (sign === ')' || sign === ']') depth--;
    else if (sign === ',' && depth === 0) {
      found.push(list.slice(from, index));
      from = index + 1;
    }
  }
  return [...found, list.slice(from)].map((member) => member.trim()).filter(Boolean);
}

/** The first `name(…)` of a selector, with what is before, in and after it. */
function call(selector: string, name: string, from = 0): [string, string, string] | undefined {
  const start = selector.indexOf(`${name}(`, from);
  if (start < 0) return undefined;
  const open = start + name.length + 1;
  let depth = 1;
  let end = open;
  for (; end < selector.length && depth > 0; end++) {
    if (selector[end] === '(') depth++;
    else if (selector[end] === ')') depth--;
  }
  if (depth > 0) throw new Error(`A bracket is open in ${selector}`);
  return [selector.slice(0, start), selector.slice(open, end - 1), selector.slice(end)];
}

/** `:not(a, b)` is of Chromium 88 too, and so is anything in it that is more than one test. */
function plainNot(selector: string): string {
  let from = 0;
  let plain = selector;
  for (let found = call(plain, ':not', from); found; found = call(plain, ':not', from)) {
    const [before, list, after] = found;
    // `[hidden]:not([hidden='until-found'])` becomes `[hidden]`: that value is of Chromium 102.
    const nots = members(list).map((member) => `:not(${member.replace(/(?<=.):not\(.*\)$/s, '')})`);
    plain = before + nots.join('') + after;
    from = before.length + nots.join('').length;
  }
  return plain;
}

/**
 * Selectors with `:where()`, for browsers before Chromium 88, which drop the whole rule. The rules
 * become a little stronger than they were. KGX writes its own styles on the elements, and those
 * still win over all of them.
 */
export function plainSelectors(list: string): string[] {
  const plain = members(list).flatMap((selector): string[] => {
    const found = call(selector, ':where');
    if (!found) return [plainNot(selector)];
    const [before, inside, after] = found;
    return (
      members(inside)
        // `:where()` ignores what may not be in it, and a pseudo-element may not.
        .filter((member) => !member.includes('::'))
        // `:focus` is there too, and an unknown name would cost the whole rule.
        .filter((member) => !member.includes(':focus-visible'))
        .flatMap((member) => plainSelectors(before + member + after))
    );
  });
  return [...new Set(plain)];
}

/** The same in the text of a script that has style sheets in its strings. */
export const plainStyles = (script: string): string =>
  script.replace(/:where\([^{}`;]*\{/g, (rule) => {
    const selectors = plainSelectors(rule.slice(0, -1));
    return `${selectors.length ? selectors.join(', ') : ':not(*)'} {`;
  });
