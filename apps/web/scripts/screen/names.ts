/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { parse, type Node } from 'acorn';

const isNode = (value: unknown): value is Node =>
  typeof value === 'object' && value !== null && typeof Reflect.get(value, 'type') === 'string';

/**
 * Names of function expressions that a parameter has too, as in `(function n(n) {})`. WebKit before
 * Safari 11 refuses the whole script for one of them in strict mode, although it is right.
 */
export function hiddenNames(script: string): { readonly start: number; readonly end: number }[] {
  const found: Node[] = [];
  const left: Node[] = [parse(script, { ecmaVersion: 'latest' })];
  for (let node = left.pop(); node; node = left.pop()) {
    if (node.type === 'FunctionExpression') {
      const id: unknown = Reflect.get(node, 'id');
      const params: unknown = Reflect.get(node, 'params');
      if (isNode(id) && Array.isArray(params))
        if (params.some((one) => Reflect.get(Object(one), 'name') === Reflect.get(id, 'name')))
          found.push(id);
    }
    for (const value of Object.values(node))
      for (const one of Array.isArray(value) ? value : [value]) if (isNode(one)) left.push(one);
  }
  return found.sort((one, other) => one.start - other.start);
}

/** Without them. The parameter hides the name, so nothing in the function could have used it. */
export function dropHiddenNames(script: string): string {
  let plain = '';
  let from = 0;
  for (const { start, end } of hiddenNames(script)) {
    plain += script.slice(from, start);
    from = end;
  }
  return plain + script.slice(from);
}
