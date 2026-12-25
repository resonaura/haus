/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import assert from 'node:assert/strict';
import * as React from 'react';
import { setTimeout as delay } from 'node:timers/promises';
import { createTestRoot } from '@kgx/react/testing';
import { HAUS_CONTENT_HOST } from '@haus/ui/gpui';
import { KgxUiProvider } from '@kgx/ui';
import { CameraModalView, CameraPtzPanel, CameraViewMode } from '@haus/ui/components';
import { createCameraClientApi } from '@haus/client/camera';
import { GpuiCameraModal } from '../../../../src/gpui/camera/modal.js';
import { createDemoSnapshot } from '@haus/ha/view/demo/snapshot';
import { defaults } from '@haus/core/preferences';
const h = React.createElement;
const now = Date.now(),
  yesterday = new Date(now);
yesterday.setDate(yesterday.getDate() - 1);
const requests: string[] = [];
let film: Parameters<NonNullable<typeof HAUS_CONTENT_HOST.renderCameraFilmstrip>>[0] | undefined;
const host: typeof HAUS_CONTENT_HOST = {
  ...HAUS_CONTENT_HOST,
  renderCameraFilmstrip(props, ctx) {
    film = props;
    const render = HAUS_CONTENT_HOST.renderCameraFilmstrip;
    assert(render, 'native filmstrip renderer');
    return render(props, ctx);
  },
};
const request = async (raw: unknown) => {
  if (!raw || typeof raw !== 'object' || !('path' in raw) || typeof raw.path !== 'string')
    throw Error('invalid request');
  const input = { path: raw.path };
  requests.push(input.path);
  if (input.path === '/api/availability') return { installed: true, state: 'started' };
  if (input.path === '/api/cameras')
    return {
      cameras: [
        {
          id: 'camera.fixture',
          enabled: true,
          motionDetection: { enabled: false, mode: 'objects' },
          motionStatus: {
            state: 'off',
            processors: [
              { value: 'auto', label: 'Automatic' },
              { value: 'miku', label: 'Miku' },
            ],
          },
        },
      ],
    };
  if (input.path.startsWith('/api/events/calendar')) return { days: [] };
  if (input.path.startsWith('/api/events?'))
    return {
      events: [
        {
          id: 'older',
          cameraId: 'camera.fixture',
          startAt: yesterday.getTime(),
          endAt: yesterday.getTime() + 10000,
          status: 'ready',
          kinds: ['motion'],
          duration: 10,
        },
      ],
      nextCursor: input.path.includes('cursor=') ? null : 'next',
      availability: {
        segments: [
          {
            cameraId: 'camera.fixture',
            startAt: now - 20000,
            endAt: now - 10000,
            state: 'offline',
          },
        ],
      },
    };
  throw Error('unexpected request ' + input.path);
};
const api = createCameraClientApi(
  () => ({ request, media: async () => new Response(), clear() {} }),
  'fixture',
);
const snapshot = createDemoSnapshot();
snapshot.states.push({
  entity_id: 'camera.fixture',
  state: 'idle',
  attributes: { friendly_name: 'Fixture' },
  last_changed: '',
});
const root = createTestRoot({ width: 1280, height: 900 });
const click = async (id: string) => {
  const el = root.renderer.findByTestId(id);
  assert(el, id);
  const b = root.renderer.getElementBounds(el.id);
  assert(b);
  root.renderer.nativeSimulateClick(b.x + b.width / 2, b.y + b.height / 2, 0);
  await delay(350);
  root.renderer.flush();
  return b;
};
try {
  await root.render(
    h(
      KgxUiProvider,
      { mode: 'dark', contentHost: host },
      h(GpuiCameraModal, {
        cameraId: 'camera.fixture',
        snapshot,
        preferences: defaults,
        allAccessories: [],
        disabled: false,
        cameraApi: api,
        onControl() {},
        onClose() {},
      }),
    ),
  );
  await delay(500);
  root.renderer.flush();
  assert(film, 'filmstrip mounted');
  assert(
    film.events.some((e) => e.id === 'older'),
    'archive has yesterday',
  );
  assert.equal(film.offline.length, 1);
  assert(film.hasEarlier, 'cursor retained');
  const list = requests.find((p) => p.startsWith('/api/events?'));
  assert(list && !list.includes('from=') && !list.includes('to='), 'unbounded date query');
  const anchor = await click('camera-calendar-toggle');
  const popup = root.renderer.findByTestId('camera-calendar-popover');
  assert(popup, 'calendar opened');
  const bounds = root.renderer.getElementBounds(popup.id);
  assert(bounds);
  assert(
    Math.abs(bounds.x + bounds.width / 2 - anchor.x - anchor.width / 2) < 2,
    JSON.stringify({ anchor, bounds }),
  );
  await click('camera-calendar-toggle');
  const deadline = performance.now() + 5000;
  while (root.renderer.findByTestId('camera-calendar-popover')) {
    assert(performance.now() < deadline, 'calendar exit completed');
    await delay(50);
    root.renderer.flush();
  }
  await click('camera-settings-toggle');
  const settings = root.renderer.findByTestId('camera-settings-popover');
  assert(settings);
  const settingsBounds = root.renderer.getElementBounds(settings.id);
  assert(
    settingsBounds &&
      settingsBounds.width <= 352 &&
      settingsBounds.x >= 0 &&
      settingsBounds.x + settingsBounds.width <= 1280 &&
      settingsBounds.y + settingsBounds.height <= 900,
  );
  assert(root.renderer.findByText('Process on'), 'processor picker visible');
  let moves = 0;
  function PtzHarness() {
    const [open, setOpen] = React.useState(false);
    return h(CameraModalView, {
      title: 'PTZ fixture',
      view: CameraViewMode.Live,
      hasSelection: false,
      calendar: null,
      fill: true,
      hasPtz: true,
      ptzOpen: open,
      settingsOpen: false,
      viewport: null,
      overlayTimeline: null,
      eventsSheet: null,
      settingsPanel: null,
      ptzPanel: h(CameraPtzPanel, {
        controls: {
          up: true,
          down: true,
          left: true,
          right: true,
          home: true,
          zoomIn: true,
          zoomOut: true,
        },
        disabled: false,
        onPress() {
          moves++;
        },
      }),
      onSelectView() {},
      onTogglePtz() {
        setOpen((v) => !v);
      },
      onToggleFill() {},
      onToggleSettings() {},
      onDismissDrawers() {
        setOpen(false);
      },
      onClose() {},
    });
  }
  await root.render(
    h(KgxUiProvider, { mode: 'dark', contentHost: HAUS_CONTENT_HOST }, h(PtzHarness)),
  );
  await delay(300);
  root.renderer.flush();
  await click('camera-ptz-toggle');
  assert(root.renderer.findByTestId('camera-ptz-popover'), 'kit PTZ popup');
  const up = await click('camera-ptz-up');
  assert(up.height >= 40 && up.width >= 40);
  assert.equal(moves, 1);
  for (const id of ['camera-ptz-home', 'camera-ptz-zoom-in', 'camera-ptz-zoom-out']) {
    const button = root.renderer.findByTestId(id);
    assert(button, id);
    const bounds = root.renderer.getElementBounds(button.id);
    assert(bounds && bounds.height >= 40, id + ' uses kit height');
  }
  await click('camera-ptz-toggle');
  assert(!root.renderer.findByTestId('camera-ptz-popover'), 'PTZ exit completes');
  console.log(
    JSON.stringify({
      passed: true,
      archive: true,
      offline: true,
      calendarCentered: true,
      calendarBounds: bounds,
      settingsBounds,
      requests: requests.filter((p) => p.startsWith('/api/events?')),
    }),
  );
} finally {
  root.unmount();
  api.clear();
}
