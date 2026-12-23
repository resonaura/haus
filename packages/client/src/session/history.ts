/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/**
 * The part of the history that this device has already seen, so that a page of a device opens at
 * once, asks only for what is new and still shows something while the hub is away. The hub is the
 * one that knows. This is no copy of its history: only what somebody opened is here, for a week,
 * within a few hundred kilobytes, and it says itself until when it goes.
 */

import { historyPoints, parseHistoryRows, type HistoryPoint } from '@haus/core/transport';
import { isRecord } from '@haus/core/record';

const HISTORY_REQUEST = 'history/history_during_period';
const REQUESTS = new Set([
  'recorder/list_statistic_ids',
  'recorder/statistics_during_period',
  HISTORY_REQUEST,
]);
export const HISTORY_LIMITS = {
  entities: 32,
  points: 4_000,
  /** Characters of the whole shelf as it is written. */
  size: 512 * 1024,
  ageMs: 7 * 86_400_000,
} as const;

/** A recorder writes a little later than things happen, so the last minute is asked for again. */
const SETTLED_MS = 60_000;
/** What is asked for twice, to notice a hub that was set back and tells another story now. */
const OVERLAP_MS = 10 * 60_000;
/** No entity has a colon in its name, so this can stand next to them in an answer. */
const UNTIL = 'haus:until';

/** Where it is between two starts of the app. Without one it goes with the app. */
export interface HistoryStore {
  read(): Promise<string | null | undefined>;
  write(value: string): Promise<void>;
}

interface Kept {
  readonly from: number;
  readonly to: number;
  readonly points: readonly HistoryPoint[];
}

type Ask = (message: Record<string, unknown>) => Promise<unknown>;

interface Range {
  readonly entity: string;
  readonly key: string;
  readonly from: number;
  readonly to: number;
}

/** Until when an answer goes, if it is only what this device remembers. */
export function rememberedUntil(answer: unknown): number | undefined {
  const until = isRecord(answer) ? answer[UNTIL] : undefined;
  return typeof until === 'number' ? until : undefined;
}

function rangeOf(message: Record<string, unknown>): Range | undefined {
  const ids: unknown = message['entity_ids'];
  if (message['type'] !== HISTORY_REQUEST || !Array.isArray(ids) || ids.length !== 1)
    return undefined;
  const [entity] = ids as readonly unknown[];
  const from = Date.parse(String(message['start_time']));
  const to = Date.parse(String(message['end_time']));
  if (typeof entity !== 'string' || !(from < to)) return undefined;
  return { entity, key: `${entity}${message['no_attributes'] ? '' : ' +'}`, from, to };
}

const answerOf = (entity: string, points: readonly HistoryPoint[]) => ({
  [entity]: points.map(({ at, state, attributes }) => ({
    s: state,
    lu: at / 1000,
    ...(attributes ? { a: attributes } : {}),
  })),
});

/** The points of a time, with the one before it: that is how things were when it began. */
const within = (points: readonly HistoryPoint[], from: number, to: number) => {
  const first = points.findIndex(({ at }) => at >= from);
  const start = first < 0 ? points.length - 1 : first - 1;
  return points.slice(Math.max(0, start)).filter(({ at }) => at <= to);
};

/** The same story in the time that both know. The first point only says how it was before. */
function agrees(kept: Kept, now: readonly HistoryPoint[], from: number): boolean {
  const said = (points: readonly HistoryPoint[]) =>
    JSON.stringify(points.filter(({ at }) => at > from + 1_000 && at <= kept.to));
  return said(kept.points) === said(now);
}

function parseShelf(value: string | null | undefined): Map<string, Kept> {
  try {
    const { v, kept } = JSON.parse(value ?? '{}') as { v?: unknown; kept?: unknown };
    if (v !== 1 || !Array.isArray(kept)) return new Map();
    return new Map(
      kept.filter(
        (entry): entry is [string, Kept] =>
          Array.isArray(entry) &&
          typeof entry[0] === 'string' &&
          isRecord(entry[1]) &&
          typeof entry[1]['from'] === 'number' &&
          typeof entry[1]['to'] === 'number' &&
          Array.isArray(entry[1]['points']),
      ),
    );
  } catch {
    return new Map();
  }
}

/** The hub took the right away. What was seen before is not for this person any more. */
const refused = (error: unknown): boolean => {
  const status = isRecord(error) || error instanceof Error ? Reflect.get(error, 'status') : 0;
  return status === 401 || status === 403;
};

export class HistoryShelf {
  /** The one that was used last is at the end. */
  private kept?: Promise<Map<string, Kept>>;
  private closed = false;

  constructor(
    private readonly store?: HistoryStore,
    private readonly now: () => number = Date.now,
  ) {}

  /**
   * Answers like the hub does. `ask` is missing while the hub is away. `known` are the entities
   * that the home has now: nothing is remembered about a device that was removed.
   */
  async read(
    message: Record<string, unknown>,
    ask: Ask | undefined,
    known?: ReadonlySet<string>,
  ): Promise<unknown> {
    if (!REQUESTS.has(String(message['type']))) throw new Error('Unsupported statistics request.');
    const range = rangeOf(message);
    if (!range) {
      if (ask) return ask(message);
      throw new Error('Reconnect to the Hub.');
    }
    const shelf = await this.load();
    const kept = shelf.get(range.key);
    if (!ask) return this.remembered(kept, range);
    try {
      const points = await this.catchUp(message, ask, range, shelf);
      await this.keep(shelf, range, points, known);
      return answerOf(range.entity, within(points, range.from, range.to));
    } catch (error) {
      if (!kept || refused(error)) throw error;
      return this.remembered(kept, range);
    }
  }

  /** Nothing is written after this, also not by an answer that is still on its way. */
  close(): void {
    this.closed = true;
  }

  private load(): Promise<Map<string, Kept>> {
    this.kept ??= (async () => parseShelf(await this.store?.read()))().catch(
      () => new Map<string, Kept>(),
    );
    return this.kept;
  }

  private remembered(kept: Kept | undefined, { entity, from, to }: Range): unknown {
    if (!kept || kept.to <= from) throw new Error('Reconnect to the Hub.');
    return {
      ...answerOf(entity, within(kept.points, Math.max(from, kept.from), to)),
      [UNTIL]: Math.min(kept.to, to),
    };
  }

  private async catchUp(
    message: Record<string, unknown>,
    ask: Ask,
    { entity, key, from }: Range,
    shelf: Map<string, Kept>,
  ): Promise<readonly HistoryPoint[]> {
    const kept = shelf.get(key);
    const read = async (start: number) => {
      const answer = await ask({ ...message, start_time: new Date(start).toISOString() });
      return historyPoints(parseHistoryRows(isRecord(answer) ? answer[entity] : undefined));
    };
    const start = kept && kept.from <= from ? Math.max(from, kept.to - OVERLAP_MS) : from;
    if (!kept || start <= from) return read(from);
    const news = await read(start);
    if (!agrees(kept, news, start)) {
      shelf.delete(key);
      return read(from);
    }
    return [
      ...kept.points.filter(({ at }) => at <= kept.to),
      ...news.filter(({ at }) => at > kept.to),
    ];
  }

  private async keep(
    shelf: Map<string, Kept>,
    { key, from, to }: Range,
    points: readonly HistoryPoint[],
    known: ReadonlySet<string> | undefined,
  ): Promise<void> {
    const end = Math.min(to, this.now() - SETTLED_MS);
    const start = Math.max(from, this.now() - HISTORY_LIMITS.ageMs);
    if (this.closed || end <= start) return;
    const before = shelf.get(key);
    // A look at one day does not throw away the week that is here.
    const whole = before && before.from < start && before.to >= start ? before : undefined;
    const joined = whole
      ? [...whole.points.filter(({ at }) => at < start), ...points.filter(({ at }) => at >= start)]
      : points;
    const first = Math.max(whole?.from ?? start, this.now() - HISTORY_LIMITS.ageMs);
    const all = within(joined, first, end);
    const most = all.slice(-HISTORY_LIMITS.points);
    shelf.delete(key);
    shelf.set(key, {
      from: most.length < all.length ? (most[0]?.at ?? first) : first,
      to: end,
      points: most,
    });
    for (const name of shelf.keys())
      if (known?.size && !known.has(name.split(' ')[0] ?? name)) shelf.delete(name);
    const write = () => JSON.stringify({ v: 1, kept: [...shelf] });
    let text = write();
    for (const name of shelf.keys()) {
      if (shelf.size <= HISTORY_LIMITS.entities && text.length <= HISTORY_LIMITS.size) break;
      shelf.delete(name);
      text = write();
    }
    // The answer is there, whether it can be kept or not.
    await this.store?.write(text).catch(() => undefined);
  }
}
