/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

/*
 * Phase 78 §9: Hub domains (top-level directories of src/) must form an acyclic runtime
 * import graph. Cross-domain dependencies go through ports owned by the consuming domain,
 * never through extra @Global(), forwardRef() or @Optional(). Type-only imports are erased
 * at runtime and are not counted. main.ts is the process entry; the other top-level files
 * are the Nest composition root.
 */

const src = resolve(dirname(fileURLToPath(import.meta.url)), '../../src');
const specifier =
  /^\s*(?:import|export)\s+(type\s+)?([^;]*?)\s+from\s+['"](\.[^'"]+)['"]|^\s*import\s+['"](\.[^'"]+)['"]|import\(\s*['"](\.[^'"]+)['"]\s*\)/gms;

function sources(directory: string): string[] {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.(ts|mjs)$/.test(name) && !name.endsWith('.d.ts') ? [path] : [];
  });
}

function domainOf(file: string): string {
  const parts = relative(src, file).split(sep);
  if (parts.length > 1) return parts[0] ?? '(root)';
  return parts[0] === 'main.ts' ? '(entry)' : '(root)';
}

/** Named imports where every binding is `type X` are erased like `import type`. */
function typeOnly(bindings: string): boolean {
  const braces = /^\{([^}]*)\}$/.exec(bindings.trim());
  if (!braces?.[1]) return false;
  const names = braces[1]
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean);
  return names.length > 0 && names.every((name) => name.startsWith('type '));
}

function resolveImport(from: string, spec: string): string | undefined {
  const base = resolve(dirname(from), spec);
  const candidates = [base.replace(/\.js$/, '.ts'), base, `${base}.ts`, join(base, 'index.ts')];
  return candidates.find((candidate) => {
    try {
      return statSync(candidate).isFile();
    } catch {
      return false;
    }
  });
}

function domainGraph(): Map<string, Map<string, string[]>> {
  const graph = new Map<string, Map<string, string[]>>();
  for (const file of sources(src)) {
    const text = readFileSync(file, 'utf8');
    for (const match of text.matchAll(specifier)) {
      const [, typeKeyword, bindings, fromSpec, sideEffect, dynamic] = match;
      if (fromSpec && (typeKeyword || typeOnly(bindings ?? ''))) continue;
      const spec = fromSpec ?? sideEffect ?? dynamic;
      const target = spec ? resolveImport(file, spec) : undefined;
      if (!target || !target.startsWith(src + sep)) continue;
      const [a, b] = [domainOf(file), domainOf(target)];
      if (a === b) continue;
      const edges = graph.get(a) ?? new Map<string, string[]>();
      edges.set(b, [...(edges.get(b) ?? []), relative(src, file)]);
      graph.set(a, edges);
    }
  }
  return graph;
}

/** Tarjan's strongly connected components with more than one domain. */
function cycles(graph: Map<string, Map<string, string[]>>): string[][] {
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const onStack = new Set<string>();
  const found: string[][] = [];
  let next = 0;
  const visit = (node: string): void => {
    index.set(node, next);
    low.set(node, next++);
    stack.push(node);
    onStack.add(node);
    for (const target of graph.get(node)?.keys() ?? []) {
      if (!index.has(target)) {
        visit(target);
        low.set(node, Math.min(low.get(node) ?? 0, low.get(target) ?? 0));
      } else if (onStack.has(target)) {
        low.set(node, Math.min(low.get(node) ?? 0, index.get(target) ?? 0));
      }
    }
    if (low.get(node) !== index.get(node)) return;
    const component: string[] = [];
    let member: string | undefined;
    do {
      member = stack.pop();
      if (member === undefined) break;
      onStack.delete(member);
      component.push(member);
    } while (member !== node);
    if (component.length > 1) found.push(component.sort());
  };
  for (const node of graph.keys()) if (!index.has(node)) visit(node);
  return found;
}

it('keeps Hub domains free of runtime import cycles (§9)', () => {
  const graph = domainGraph();
  const found = cycles(graph);
  const explain = found.map((component) =>
    component.flatMap((a) =>
      component
        .filter((b) => graph.get(a)?.has(b))
        .map((b) => `${a} -> ${b}: ${graph.get(a)?.get(b)?.slice(0, 3).join(', ')}`),
    ),
  );
  expect(explain).toEqual([]);
});

/** Process layers above the Nest composition root: entry, bootstrap and CLI commands. */
const processLayers = new Set(['(entry)', '(root)', 'runtime', 'cli']);

it('keeps platform and capability contracts below every domain', () => {
  const graph = domainGraph();
  expect([...(graph.get('platform')?.keys() ?? [])]).toEqual([]);
  expect([...(graph.get('capabilities')?.keys() ?? [])]).toEqual([]);
  for (const [domain, edges] of graph) {
    if (processLayers.has(domain)) continue;
    expect({ domain, root: edges.get('(root)') }).toEqual({ domain, root: undefined });
  }
});
