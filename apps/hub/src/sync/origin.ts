/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { createHash } from 'node:crypto';
import { open, readFile, rename } from 'node:fs/promises';
import { isSyncNodeId } from '@haus/core/sync';
import { isRecord } from '@haus/core/record';

/** Sync node id: the Hub id when it fits the cursor alphabet, else a stable digest of it. */
export function syncNodeId(hubId: string): string {
  return isSyncNodeId(hubId)
    ? hubId
    : `h${createHash('sha256').update(hubId).digest('hex').slice(0, 32)}`;
}

export interface ServedMark {
  readonly epoch: number;
  readonly seq: number;
}

const counter = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

/**
 * Highest config sequence this Hub ever served, kept beside (not inside) the catalog. A catalog
 * restored from a backup or copied from elsewhere carries its own journal, which may lag what
 * clients already hold; comparing it with this mark is how the Hub notices and starts a new epoch
 * instead of serving pages that silently skip the lost changes (Phase 78 §25.1).
 */
export class ServedWatermark {
  private mark: ServedMark | undefined;
  private writing: Promise<void> = Promise.resolve();

  constructor(private readonly file: string | undefined) {}

  async load(): Promise<ServedMark | undefined> {
    if (!this.file) return this.mark;
    const text = await readFile(this.file, 'utf8').catch((error: unknown) => {
      if (isRecord(error) && error.code === 'ENOENT') return undefined;
      throw error;
    });
    if (text === undefined) return (this.mark = undefined);
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      // Corrupted watermark file: force callers to treat the journal as lagging by signaling a fresh epoch.
      this.corrupted = true;
      this.mark = undefined;
      return undefined;
    }
    this.mark =
      isRecord(value) && counter(value.epoch) && counter(value.seq)
        ? { epoch: value.epoch, seq: value.seq }
        : undefined;
    if (this.mark === undefined) this.corrupted = true;
    return this.mark;
  }

  private corrupted = false;

  get wasCorrupted(): boolean {
    return this.corrupted;
  }

  get current(): ServedMark | undefined {
    return this.mark;
  }

  /** Durably records `mark` before the caller hands a cursor at or below it to a client. */
  advance(mark: ServedMark): Promise<void> {
    const run = this.writing.then(async () => {
      const known = this.mark;
      if (known && known.epoch === mark.epoch && known.seq >= mark.seq) return;
      if (this.file) {
        const temporary = `${this.file}.${process.pid}.tmp`;
        const handle = await open(temporary, 'w', 0o600);
        try {
          await handle.writeFile(JSON.stringify(mark));
          await handle.sync();
        } finally {
          await handle.close();
        }
        await rename(temporary, this.file);
      }
      this.mark = mark;
    });
    this.writing = run.catch(() => undefined);
    return run;
  }
}
