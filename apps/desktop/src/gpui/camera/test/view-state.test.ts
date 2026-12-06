/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { CameraEvent } from '@haus/core/transport';
import { CameraViewMode } from '@haus/ui/components';
import { describe, expect, it } from 'vitest';
import { resolveCameraViewSelection } from '../modal-stage.js';

const RECORDING: CameraEvent = {
  id: '00000000-0000-0000-0000-000000000001',
  cameraId: 'camera.outdoor_camera',
  kinds: ['motion'],
  status: 'ready',
  startAt: 1_700_000_000_000,
  endAt: 1_700_000_010_000,
  duration: 10,
  bytes: 1024,
};

describe('resolveCameraViewSelection', () => {
  it('treats clicking Live while already playing Live as a no-op', () => {
    expect(
      resolveCameraViewSelection(
        {
          view: CameraViewMode.Live,
          selectedRecording: undefined,
          liveState: 'playing',
          playing: true,
        },
        CameraViewMode.Live,
      ),
    ).toEqual({ type: 'noop' });

    expect(
      resolveCameraViewSelection(
        {
          view: CameraViewMode.Live,
          selectedRecording: undefined,
          liveState: 'connecting',
          playing: true,
        },
        CameraViewMode.Live,
      ),
    ).toEqual({ type: 'noop' });

    expect(
      resolveCameraViewSelection(
        {
          view: CameraViewMode.Live,
          selectedRecording: undefined,
          liveState: 'reconnecting',
          playing: true,
        },
        CameraViewMode.Live,
      ),
    ).toEqual({ type: 'noop' });
  });

  it('retries Live when clicking Live after a stopped error state', () => {
    expect(
      resolveCameraViewSelection(
        {
          view: CameraViewMode.Live,
          selectedRecording: undefined,
          liveState: 'stopped',
          playing: true,
        },
        CameraViewMode.Live,
      ),
    ).toEqual({ type: 'retry' });
  });

  it('transitions cleanly from Live to Events and back to Live', () => {
    expect(
      resolveCameraViewSelection(
        {
          view: CameraViewMode.Live,
          selectedRecording: undefined,
          liveState: 'playing',
          playing: true,
        },
        CameraViewMode.Events,
      ),
    ).toEqual({
      type: 'transition',
      view: CameraViewMode.Events,
      selectedRecording: undefined,
    });

    expect(
      resolveCameraViewSelection(
        {
          view: CameraViewMode.Events,
          selectedRecording: undefined,
          liveState: 'playing',
          playing: true,
        },
        CameraViewMode.Events,
      ),
    ).toEqual({ type: 'noop' });

    expect(
      resolveCameraViewSelection(
        {
          view: CameraViewMode.Events,
          selectedRecording: undefined,
          liveState: 'playing',
          playing: true,
        },
        CameraViewMode.Live,
      ),
    ).toEqual({
      type: 'transition',
      view: CameraViewMode.Live,
      selectedRecording: undefined,
      liveState: 'connecting',
      playing: true,
    });
  });

  it('returns to Live when clicking Live while viewing a selected recording', () => {
    expect(
      resolveCameraViewSelection(
        {
          view: CameraViewMode.Live,
          selectedRecording: RECORDING,
          liveState: 'playing',
          playing: false,
        },
        CameraViewMode.Live,
      ),
    ).toEqual({
      type: 'transition',
      view: CameraViewMode.Live,
      selectedRecording: undefined,
      liveState: 'connecting',
      playing: true,
    });

    expect(
      resolveCameraViewSelection(
        {
          view: CameraViewMode.Events,
          selectedRecording: RECORDING,
          liveState: 'playing',
          playing: true,
        },
        CameraViewMode.Live,
      ),
    ).toEqual({
      type: 'transition',
      view: CameraViewMode.Live,
      selectedRecording: undefined,
      liveState: 'connecting',
      playing: true,
    });
  });

  it('preserves a selected recording when switching from Live to Events', () => {
    expect(
      resolveCameraViewSelection(
        {
          view: CameraViewMode.Live,
          selectedRecording: RECORDING,
          liveState: 'playing',
          playing: true,
        },
        CameraViewMode.Events,
      ),
    ).toEqual({
      type: 'transition',
      view: CameraViewMode.Events,
      selectedRecording: RECORDING,
    });
  });
});
