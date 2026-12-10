/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { ReactElement, RefObject } from 'react';
import type { CameraAvailability } from '@haus/core/transport';
import type { RenderContext } from '@kgx/host';
import type { CameraFilmstripEvent } from './layout.js';

// The recording timeline is Haus's own leaf: hosts that can draw it add `renderCameraFilmstrip`.
declare module '@kgx/host' {
  interface UiHostExtensions {
    renderCameraFilmstrip?(props: HostCameraFilmstripProps, context: RenderContext): ReactElement;
  }
}

export interface HostCameraFilmstripProps {
  readonly onOverflowChange?: (edges: { readonly left: boolean; readonly right: boolean }) => void;
  readonly appearance?: 'dark' | 'light';
  readonly events: readonly CameraFilmstripEvent[];
  readonly offline: readonly CameraAvailability[];
  readonly selected?: CameraFilmstripEvent;
  readonly playback: { seconds: number; duration: number; playing: boolean };
  readonly playbackElement?: RefObject<HTMLVideoElement | null>;
  readonly centerRef?: RefObject<HTMLElement | null>;
  readonly playbackIntent?: boolean;
  readonly clock?: {
    host?: RefObject<HTMLElement | null>;
    time: RefObject<HTMLElement | null>;
    day: RefObject<HTMLElement | null>;
  };
  readonly onScrubStart?: () => void;
  readonly onSelect: (id: string) => void;
  readonly onScrub: (id: string, seconds: number, playing: boolean) => void;
  readonly onEarlier?: () => void;
  readonly hasEarlier?: boolean;
  readonly hasLater?: boolean;
  readonly followRevision?: number;
  /** Scroll the timeline to a specific clip (or Live when `eventId` is omitted) without selecting it. */
  readonly scrollTarget?: { readonly revision: number; readonly eventId?: string };
  readonly onLater?: () => void;
  readonly onDayChange?: (at: number) => void;
  readonly loading?: boolean;

  readonly thumbnailSource?: (id: string, signal: AbortSignal) => string | Promise<string>;
  readonly readPlaybackClock?: () => {
    seconds: number;
    duration: number;
    playing: boolean;
    ready: boolean;
  };
}
