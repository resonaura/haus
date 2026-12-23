/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { SecureKeyValueStore } from './mobile-persistence.js';

/** A home this device can open. What lets it in is kept elsewhere, under its `id`. */
export interface SavedHome {
  readonly id: string;
  readonly kind: 'haus-hub' | 'home-assistant';
  readonly name: string;
  readonly url: string;
}

interface Shelf {
  /** The one that was open last. */
  readonly last?: string;
  readonly homes: readonly SavedHome[];
  /** A home that may have let this device in already, and is not on the list yet. */
  readonly coming?: string;
}

const KEY = 'haus.mobile.homes.v1';
/** Secure storage promises no more than two kilobytes for a value. */
const MOST = 8;
const NAME_LENGTH = 48;
const EMPTY: Shelf = { homes: [] };

function parseHome(value: unknown): SavedHome | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { id, kind, name, url } = value as Partial<Record<keyof SavedHome, unknown>>;
  return typeof id === 'string' &&
    /^[a-z0-9]{1,8}$/.test(id) &&
    (kind === 'haus-hub' || kind === 'home-assistant') &&
    typeof name === 'string' &&
    typeof url === 'string'
    ? { id, kind, name, url }
    : undefined;
}

/** The list of homes on this device. There are no secrets in it. */
export class SavedHomes {
  private shelf?: Shelf;
  private write: Promise<void> = Promise.resolve();

  constructor(private readonly store: SecureKeyValueStore) {}

  async read(): Promise<Shelf> {
    if (this.shelf) return this.shelf;
    // A phone that is locked does not answer. That is not a phone without homes, so it fails here
    // and is asked again, or the next home to be kept would take the place of all the others.
    const kept = await this.store.get(KEY);
    let found: unknown;
    try {
      found = JSON.parse(kept ?? 'null');
    } catch {
      found = null;
    }
    const shelf = found as Partial<Record<keyof Shelf, unknown>> | null;
    const homes = Array.isArray(shelf?.homes)
      ? shelf.homes.flatMap((entry) => parseHome(entry) ?? [])
      : [];
    this.shelf = {
      homes,
      ...(homes.some(({ id }) => id === shelf?.last) ? { last: String(shelf?.last) } : {}),
      ...(typeof shelf?.coming === 'string' ? { coming: shelf.coming } : {}),
    };
    return this.shelf;
  }

  /** A place for one more. Never one that was used before: a late farewell clears what it finds. */
  async freeId(): Promise<string> {
    const { homes } = await this.read();
    if (homes.length >= MOST) throw new Error('too_many_homes');
    for (;;) {
      const id = `h${Math.random().toString(36).slice(2, 8)}`;
      if (!homes.some((home) => home.id === id)) return id;
    }
  }

  /**
   * Notes where the secrets of the next home go, or that there is none to come. An app that is
   * killed before the home is on the list would not know that they are there.
   */
  async expect(coming?: string): Promise<void> {
    const { coming: _before, ...shelf } = await this.read();
    await this.save({ ...shelf, ...(coming ? { coming } : {}) });
  }

  /** Keeps a home, or what is new about it, and makes it the one that opens next time. */
  async keep(home: SavedHome): Promise<void> {
    const { homes, coming } = await this.read();
    const next = { ...home, name: home.name.slice(0, NAME_LENGTH) };
    const known = homes.some(({ id }) => id === home.id);
    await this.save({
      last: home.id,
      homes: known ? homes.map((entry) => (entry.id === home.id ? next : entry)) : [...homes, next],
      ...(coming && coming !== home.id ? { coming } : {}),
    });
  }

  async drop(id: string): Promise<void> {
    const { homes, last, coming } = await this.read();
    const rest = homes.filter((home) => home.id !== id);
    const next = last === id ? rest[0]?.id : last;
    await this.save({
      homes: rest,
      ...(next ? { last: next } : {}),
      ...(coming ? { coming } : {}),
    });
  }

  private save(shelf: Shelf): Promise<void> {
    const { shelf: before = EMPTY } = this;
    this.shelf = shelf;
    if (JSON.stringify(before) === JSON.stringify(shelf)) return this.write;
    this.write = this.write
      .catch(() => undefined)
      .then(() =>
        this.shelf?.homes.length || this.shelf?.coming
          ? this.store.set(KEY, JSON.stringify(this.shelf))
          : this.store.remove(KEY),
      );
    return this.write;
  }
}
