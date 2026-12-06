/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import type { CameraSettings } from '../../ha/camera-settings';
import { activityPlacementNotice } from './activity-assist-status';

let mockedCamera: Partial<CameraSettings> | undefined;
vi.mock('../../hooks/useCameraSettings', () => ({
  useCameraSettings: () => mockedCamera as CameraSettings | undefined,
}));

const { MotionCaptureSettings } = await import('./MotionCaptureSettings');

it('explains NVR selection without a Home Assistant load warning', () => {
  const notice = activityPlacementNotice({
    state: 'off',
    placement: 'nvr',
    processor: 'Media server',
  });
  expect(notice?.warning).toBe(false);
  expect(notice?.title).toBe('Media server');
  expect(notice?.description).toContain('least-loaded');
});
it('shows the host-load warning even before Activity assist is enabled', () => {
  const notice = activityPlacementNotice({
    state: 'off',
    placement: 'home',
    processor: 'Home Assistant',
    fallbackReason: 'no_nodes',
  });
  expect(notice?.warning).toBe(true);
  expect(notice?.description).toContain('No NVR nodes');
  expect(notice?.description).toContain('significant load');
  expect(notice?.title).toContain('Home Assistant');
});
it('distinguishes node outages, capacity waiting and an unsupported host', () => {
  expect(
    activityPlacementNotice({
      state: 'waiting',
      placement: 'home',
      fallbackReason: 'nodes_unavailable',
      blocked: 'capacity',
    })?.description,
  ).toContain('waits');
  expect(
    activityPlacementNotice({ state: 'waiting', placement: 'home', fallbackReason: 'nodes_busy' })
      ?.description,
  ).toContain('busy or recovering');
  expect(
    activityPlacementNotice({ state: 'off', placement: 'home', blocked: 'unsupported' })
      ?.description,
  ).toContain('cannot run local analysis');
  expect(activityPlacementNotice({ state: 'off' })).toBeUndefined();
});

it('selects Stream only by default when recording is false, omitted, or still loading, and switches to Stream & Record when enabled', () => {
  const selectedStreamOnly =
    /<button\b(?=[^>]* aria-pressed="true")(?=[^>]* id="camera-policy-stream")(?=[^>]* data-haus-variant="filled")[^>]*><span\b[^>]*>Stream only<\/span>(?:<span\b[^>]*aria-hidden="true"[^>]*><\/span>)?<\/button>/;
  const unselectedStreamOnly =
    /<button\b(?=[^>]* aria-pressed="false")(?=[^>]* id="camera-policy-stream")(?=[^>]* data-haus-variant="plain")[^>]*><span\b[^>]*>Stream only<\/span>(?:<span\b[^>]*aria-hidden="true"[^>]*><\/span>)?<\/button>/;
  const selectedRecord =
    /<button\b(?=[^>]* aria-pressed="true")(?=[^>]* id="camera-policy-record")(?=[^>]* data-haus-variant="filled")[^>]*><span\b[^>]*>Stream &amp; Record<\/span>(?:<span\b[^>]*aria-hidden="true"[^>]*><\/span>)?<\/button>/;
  const unselectedRecord =
    /<button\b(?=[^>]* aria-pressed="false")(?=[^>]* id="camera-policy-record")(?=[^>]* data-haus-variant="plain")[^>]*><span\b[^>]*>Stream &amp; Record<\/span>(?:<span\b[^>]*aria-hidden="true"[^>]*><\/span>)?<\/button>/;

  mockedCamera = undefined;
  const loadingHtml = renderToStaticMarkup(
    createElement(MotionCaptureSettings, { cameraId: 'camera.guinea' }),
  );
  expect(loadingHtml).toMatch(selectedStreamOnly);
  expect(loadingHtml).toMatch(unselectedRecord);
  expect(loadingHtml).toMatch(/<button\b(?=[^>]* id="camera-policy-record")[^>]* disabled=""/);

  mockedCamera = { id: 'camera.guinea' };
  const omittedHtml = renderToStaticMarkup(
    createElement(MotionCaptureSettings, { cameraId: 'camera.guinea' }),
  );
  expect(omittedHtml).toMatch(selectedStreamOnly);
  expect(omittedHtml).toMatch(unselectedRecord);

  mockedCamera = { id: 'camera.guinea', enabled: false };
  const streamOnlyHtml = renderToStaticMarkup(
    createElement(MotionCaptureSettings, { cameraId: 'camera.guinea' }),
  );
  expect(streamOnlyHtml).toMatch(selectedStreamOnly);
  expect(streamOnlyHtml).toMatch(unselectedRecord);

  mockedCamera = { id: 'camera.guinea', enabled: true };
  const recordHtml = renderToStaticMarkup(
    createElement(MotionCaptureSettings, { cameraId: 'camera.guinea' }),
  );
  expect(recordHtml).toMatch(unselectedStreamOnly);
  expect(recordHtml).toMatch(selectedRecord);
});
