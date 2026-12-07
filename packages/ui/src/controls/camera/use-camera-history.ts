/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  demoCameraEvents,
  mergeHistory,
  recordingDay,
  recordingDayRange,
  type CameraEvent,
  type CameraHistoryPage,
} from '@haus/core/transport';

export interface CameraServiceAvailability {
  readonly installed: boolean;
  readonly state?: string;
}

export interface CameraEventsQuery {
  readonly from?: number;
  readonly to?: number;
  readonly kind?: string;
  readonly status?: string;
  readonly cursor?: string;
  readonly direction?: 'older' | 'newer';
}

export interface CameraHistoryPort {
  availability(): Promise<CameraServiceAvailability>;
  historyPage(cameraId: string, query?: CameraEventsQuery): Promise<CameraHistoryPage>;
}

const empty = (): CameraHistoryPage => ({ events: [], periods: [], older: null, newer: null });
const MAX_CALENDAR_JUMP_PAGES = 6;

/** Continuous timeline history in Live view; day-filtered archive in expanded Events view. */
export function useCameraHistory(
  cameraId: string,
  api: CameraHistoryPort | undefined,
  demo: boolean,
  day: string,
  expanded: boolean,
  kind: string,
) {
  const [data, setData] = useState(empty);
  const [availability, setAvailability] = useState<CameraServiceAvailability>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const current = useRef(data);
  current.current = data;
  const generation = useRef(0);
  const paging = useRef(false);
  const paged = useRef(false);
  const retryAfter = useRef(0);
  const initialLoad = useRef<Promise<void>>(Promise.resolve());
  const key = expanded ? `${cameraId}:events:${day}:${kind}` : `${cameraId}:timeline`;

  useEffect(() => {
    const epoch = ++generation.current;
    let active = true;
    let refreshing = false;
    paged.current = false;
    paging.current = false;
    retryAfter.current = 0;
    if (
      current.current.events.length > 0 ||
      current.current.periods.length > 0 ||
      current.current.older !== null ||
      current.current.newer !== null
    ) {
      const reset = empty();
      current.current = reset;
      setData(reset);
    }
    setError('');
    setAvailability(undefined);
    if (demo) {
      const events =
        !expanded || day === recordingDay(Date.now()) ? demoCameraEvents(cameraId) : [];
      const next = {
        ...empty(),
        events: expanded
          ? events.filter((item) => kind === 'all' || item.kinds.includes(kind))
          : events,
      };
      current.current = next;
      setData(next);
      setLoading(false);
      initialLoad.current = Promise.resolve();
      return;
    }
    if (!api) {
      setLoading(false);
      initialLoad.current = Promise.resolve();
      return;
    }
    setLoading(true);
    const range = recordingDayRange(day);
    const refresh = async () => {
      if (refreshing || paging.current) return;
      refreshing = true;
      try {
        const service = await api.availability();
        if (!active) return;
        setAvailability(service);
        if (!service.installed || service.state !== 'started') return;
        const page = await api.historyPage(
          cameraId,
          expanded ? { from: range.from, to: range.to - 1, kind } : { status: 'ready' },
        );
        if (!active || generation.current !== epoch) return;
        setData((old) => {
          const next = {
            ...mergeHistory(old, page),
            older: paged.current ? old.older : page.older,
            newer: paged.current ? old.newer : page.newer,
          };
          current.current = next;
          return next;
        });
        setError('');
      } catch (reason) {
        if (active) {
          setError(reason instanceof Error ? reason.message : 'Could not load camera history.');
        }
      } finally {
        refreshing = false;
        if (active && !paging.current) setLoading(false);
      }
    };
    initialLoad.current = refresh();
    const timer = setInterval(() => void refresh(), 5000);
    return () => {
      active = false;
      ++generation.current;
      clearInterval(timer);
    };
  }, [key, cameraId, api, demo, expanded]);

  const load = useCallback(
    async (direction: 'older' | 'newer') => {
      const cursor = current.current[direction];
      if (!api || expanded || !cursor || paging.current || Date.now() < retryAfter.current) return;
      const epoch = generation.current;
      paging.current = true;
      setLoading(true);
      try {
        const page = await api.historyPage(cameraId, { cursor, direction, status: 'ready' });
        if (generation.current !== epoch) return;
        paged.current = true;
        const next = page.older === cursor ? null : page.older;
        setData((old) => {
          const merged = {
            ...mergeHistory(old, page),
            older: direction === 'older' ? next : old.older,
            newer: direction === 'newer' ? next : old.newer,
          };
          current.current = merged;
          return merged;
        });
        setError('');
      } catch (reason) {
        if (generation.current === epoch) {
          retryAfter.current = Date.now() + 5000;
          setError(reason instanceof Error ? reason.message : 'Could not load camera history.');
        }
      } finally {
        if (generation.current === epoch) {
          paging.current = false;
          setLoading(false);
        }
      }
    },
    [api, cameraId, expanded],
  );

  const ensureDayLoaded = useCallback(
    async (targetDay: string): Promise<readonly CameraEvent[]> => {
      await initialLoad.current;
      if (demo || !api || expanded) return current.current.events;
      const { from } = recordingDayRange(targetDay);
      const isCovered = (state: CameraHistoryPage) => {
        const oldest = state.events.at(-1);
        return !state.older || (oldest !== undefined && oldest.startAt < from);
      };
      if (isCovered(current.current)) return current.current.events;
      const epoch = generation.current;
      paging.current = true;
      setLoading(true);
      let merged = current.current;
      try {
        let pages = 0;
        while (merged.older && !isCovered(merged) && pages < MAX_CALENDAR_JUMP_PAGES) {
          const cursor = merged.older;
          const page = await api.historyPage(cameraId, {
            cursor,
            direction: 'older',
            status: 'ready',
          });
          if (generation.current !== epoch) return current.current.events;
          paged.current = true;
          const nextOlder = page.older === cursor ? null : page.older;
          merged = {
            ...mergeHistory(merged, page),
            older: nextOlder,
            newer: merged.newer,
          };
          current.current = merged;
          setData(merged);
          pages++;
        }
        if (!isCovered(merged)) {
          const page = await api.historyPage(cameraId, {
            from,
            direction: 'newer',
            status: 'ready',
          });
          if (generation.current !== epoch) return current.current.events;
          paged.current = true;
          merged = {
            ...mergeHistory(merged, page),
            older: merged.older,
            newer: merged.newer,
          };
          current.current = merged;
          setData(merged);
        }
        setError('');
        return merged.events;
      } catch (reason) {
        if (generation.current === epoch) {
          setError(reason instanceof Error ? reason.message : 'Could not load camera history.');
        }
        return current.current.events;
      } finally {
        if (generation.current === epoch) {
          paging.current = false;
          setLoading(false);
        }
      }
    },
    [api, cameraId, demo, expanded],
  );

  const earlier = useCallback(() => void load('older'), [load]);
  const later = useCallback(() => void load('newer'), [load]);
  const setEvents = useCallback(
    (next: typeof data.events | ((old: typeof data.events) => typeof data.events)) => {
      setData((old) => {
        const updated = { ...old, events: typeof next === 'function' ? next(old.events) : next };
        current.current = updated;
        return updated;
      });
    },
    [],
  );

  return {
    ...data,
    availability,
    loading,
    error,
    setError,
    setEvents,
    earlier,
    later,
    ensureDayLoaded,
  };
}
