/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { useCallback, useEffect, useRef, useState } from 'react';
import { demoCameraEvents, recordingDay, recordingDayRange } from '@haus/core/transport';
import { mergeHistory, type CameraHistoryPage } from '../../shared/camera/history.js';
import type { CameraServiceAvailability, GpuiCameraApi } from './transport.js';

const empty = (): CameraHistoryPage => ({ events: [], periods: [], older: null, newer: null });

/** Calendar anchors a bounded archive window; scrolling pages through all retained history. */
export function useCameraHistory(
  cameraId: string,
  api: GpuiCameraApi | undefined,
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
  const key = `${cameraId}:${day}:${expanded}:${kind}`;
  useEffect(() => {
    const epoch = ++generation.current;
    let active = true,
      refreshing = false;
    paged.current = false;
    paging.current = false;
    retryAfter.current = 0;
    setData(empty());
    setError('');
    setAvailability(undefined);
    if (demo) {
      const events = day === recordingDay(Date.now()) ? demoCameraEvents(cameraId) : [];
      setData({
        ...empty(),
        events: events.filter((item) => kind === 'all' || item.kinds.includes(kind)),
      });
      setLoading(false);
      return;
    }
    if (!api) {
      setLoading(false);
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
          expanded
            ? { from: range.from, to: range.to - 1, kind }
            : {
                to:
                  day === recordingDay(Date.now()) || (paged.current && !current.current.newer)
                    ? undefined
                    : range.to - 1,
                status: 'ready',
              },
        );
        if (!active || generation.current !== epoch) return;
        setData((old) => ({
          ...mergeHistory(old, page),
          older: paged.current ? old.older : page.older,
          newer: paged.current ? old.newer : page.newer,
        }));
        setError('');
      } catch (reason) {
        if (active)
          setError(reason instanceof Error ? reason.message : 'Could not load camera history.');
      } finally {
        refreshing = false;
        if (active && !paging.current) setLoading(false);
      }
    };
    void refresh();
    const timer = setInterval(() => void refresh(), 5000);
    return () => {
      active = false;
      ++generation.current;
      clearInterval(timer);
    };
  }, [key, cameraId, api, demo, day, expanded, kind]);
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
        setData((old) => ({
          ...mergeHistory(old, page),
          older: direction === 'older' ? next : old.older,
          newer: direction === 'newer' ? next : old.newer,
        }));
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
  const earlier = useCallback(() => void load('older'), [load]);
  const later = useCallback(() => void load('newer'), [load]);
  const setEvents = useCallback(
    (next: typeof data.events | ((old: typeof data.events) => typeof data.events)) => {
      setData((old) => ({ ...old, events: typeof next === 'function' ? next(old.events) : next }));
    },
    [],
  );
  return { ...data, availability, loading, error, setError, setEvents, earlier, later };
}
