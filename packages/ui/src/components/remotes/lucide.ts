/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useEffect, useSyncExternalStore } from 'react';

export type LucideNodes = ReadonlyArray<
  readonly [string, Readonly<Record<string, string | number | undefined>>]
>;

/** Converts Lucide's PascalCase export names to the kebab-case ids stored in remote layouts. */
export function lucideKebab(name: string): string {
  return name
    .replace(/([A-Z])([A-Z][a-z])/g, '$1-$2')
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .replace(/([A-Za-z])([0-9])/g, '$1-$2')
    .toLowerCase();
}

let catalog: ReadonlyMap<string, LucideNodes> | null = null;
let pending: Promise<void> | null = null;
const listeners = new Set<() => void>();

/**
 * Loads the complete Lucide set on first use. It is a dynamic import so clients that never open
 * a remote do not pay for ~2k icon definitions at startup.
 */
export function loadLucideCatalog(): Promise<void> {
  if (catalog) return Promise.resolve();
  pending ??= import('lucide').then((module) => {
    const entries = Object.entries(module.icons) as [string, LucideNodes][];
    catalog = new Map(entries.map(([name, nodes]) => [lucideKebab(name), nodes]));
    for (const listener of listeners) listener();
  });
  return pending;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The lazily loaded catalog, or null while it is loading; starts loading when `enabled`. */
export function useLucideCatalog(enabled = true): ReadonlyMap<string, LucideNodes> | null {
  const value = useSyncExternalStore(
    subscribe,
    () => catalog,
    () => null,
  );
  useEffect(() => {
    if (enabled && !catalog) void loadLucideCatalog();
  }, [enabled]);
  return value;
}
