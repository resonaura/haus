/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { expect, it, vi } from 'vitest';
import { createGpuiCameraApi } from '../../../src/gpui/camera/transport.js';
import { mergeHistory, parseHistoryPage } from '../../../src/shared/camera/history.js';

const event = (id: string, startAt: number) => ({
  id,
  cameraId: 'camera.outdoor',
  startAt,
  endAt: startAt + 1000,
  status: 'ready',
  kinds: ['motion'],
  duration: 1,
});
it('retains older recordings, cursor directions and offline intervals through the native transport', async () => {
  const request = vi.fn(async (_input: unknown) => ({
    events: [event('yesterday', 100)],
    nextCursor: 'page2',
    newestCursor: 'latest',
    availability: {
      segments: [{ cameraId: 'camera.outdoor', startAt: 200, endAt: 300, state: 'offline' }],
    },
  }));
  const api = createGpuiCameraApi(() => ({ request, media: vi.fn(), clear: vi.fn() }), 'fixture');
  const page = await api.historyPage('camera.outdoor', { status: 'ready' });
  const path = request.mock.calls[0]?.[0];
  expect(path).toMatchObject({ method: 'GET' });
  expect(JSON.stringify(path)).toContain('status=ready');
  expect(JSON.stringify(path)).not.toContain('from=');
  expect(JSON.stringify(path)).not.toContain('to=');
  expect(page.events[0]?.id).toBe('yesterday');
  expect(page.older).toBe('page2');
  expect(page.newer).toBe('latest');
  expect(page.periods[0]?.state).toBe('offline');
  await api.historyPage('camera.outdoor', { cursor: 'page2', direction: 'older', status: 'ready' });
  expect(JSON.stringify(request.mock.calls[1])).toContain('direction=older');
});
it('merges overlapping pages and refreshes an open outage without losing older history', () => {
  const old = parseHistoryPage({
    items: [event('one', 1)],
    cursor: 'old',
    availability: [{ cameraId: 'camera.outdoor', startAt: 2, endAt: 3, state: 'offline' }],
  });
  const page = parseHistoryPage({
    events: [event('one', 1), event('two', 4)],
    availability: {
      segments: [
        { cameraId: 'camera.outdoor', startAt: 2, endAt: 5, state: 'offline' },
        { startAt: NaN, endAt: 8, state: 'offline' },
      ],
    },
  });
  const merged = mergeHistory(old, page);
  expect(merged.events.map((item) => item.id)).toEqual(['two', 'one']);
  expect(merged.periods).toEqual([
    { cameraId: 'camera.outdoor', startAt: 2, endAt: 5, state: 'offline' },
  ]);
});
