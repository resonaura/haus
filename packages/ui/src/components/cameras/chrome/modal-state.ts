/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { CameraEvent } from '@haus/core/transport';
import { CameraViewMode } from '../chrome.js';

export type CameraLiveState = 'connecting' | 'playing' | 'reconnecting' | 'stopped';

export interface CameraViewState {
  readonly view: CameraViewMode;
  readonly selectedRecording?: CameraEvent;
  readonly liveState: CameraLiveState;
  readonly playing: boolean;
}

export type CameraViewAction =
  | { readonly type: 'noop' }
  | { readonly type: 'retry' }
  | {
      readonly type: 'transition';
      readonly view: CameraViewMode;
      readonly selectedRecording?: CameraEvent;
      readonly liveState?: CameraLiveState;
      readonly playing?: boolean;
    };

/** Resolve Live/Events tab switches without resetting an already-playing live viewport. */
export function resolveCameraViewSelection(
  current: CameraViewState,
  nextView: CameraViewMode,
): CameraViewAction {
  if (nextView === CameraViewMode.Live) {
    if (current.view === CameraViewMode.Live && !current.selectedRecording) {
      return current.liveState === 'stopped' ? { type: 'retry' } : { type: 'noop' };
    }
    return {
      type: 'transition',
      view: CameraViewMode.Live,
      selectedRecording: undefined,
      liveState: 'connecting',
      playing: true,
    };
  }
  if (current.view === nextView) return { type: 'noop' };
  return {
    type: 'transition',
    view: nextView,
    selectedRecording: current.selectedRecording,
  };
}

export function cameraStatusTag({
  selectedRecording,
  demo,
  available,
  entityState,
  streaming,
  liveState,
}: {
  readonly selectedRecording?: CameraEvent;
  readonly demo?: boolean;
  readonly available: boolean;
  readonly entityState: string;
  readonly streaming: boolean;
  readonly liveState: CameraLiveState;
}): string | undefined {
  if (selectedRecording) return undefined;
  if (demo) return 'DEMO · STILL IMAGE';
  if (!available) return entityState === 'off' ? 'OFF' : 'OFFLINE';
  if (streaming) return liveState === 'playing' ? undefined : liveState.toUpperCase();
  return 'SNAPSHOT';
}
