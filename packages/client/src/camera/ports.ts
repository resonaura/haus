/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { ReactNode } from 'react';
import type {
  CameraDeviceConfig,
  CameraEvent,
  CameraHistoryPage,
  CameraHomeKitStatus,
  CameraSpotlightCommand,
  CameraTalkPort,
} from '@haus/core/transport';
import type { CameraReconnectPort, HomeKitBridgeQrSvg } from '@haus/ui/components';
import type { CameraEventsQuery, CameraServiceAvailability } from '@haus/ui/controls';
import type {
  HostVideoEvent,
  HostVideoFrame,
  HostVideoFramePlayback,
  HostVideoProps,
} from '@haus/ui/renderers';

export type CameraPlaybackStatus = (status: 'playing' | 'reconnecting') => void;

export interface CameraRecordingPlaybackOptions {
  readonly original?: boolean;
  readonly startSeconds?: number;
  readonly onStatus?: CameraPlaybackStatus;
  readonly audio?: HostVideoFramePlayback['audio'];
}

export interface CameraStreamPort {
  hold(hub: string, id: string, signal: AbortSignal): () => void;
  prewarm?(hub: string, id: string, signal: AbortSignal): () => void;
  open(
    hub: string,
    id: string,
    signal: AbortSignal,
    onStatus?: CameraPlaybackStatus,
    audio?: HostVideoFramePlayback['audio'],
  ): AsyncIterable<HostVideoFrame>;
  openRecording(
    hub: string,
    eventId: string,
    signal: AbortSignal,
    options?: CameraRecordingPlaybackOptions,
  ): AsyncIterable<HostVideoFrame>;
  thumbnail(hub: string, id: string, signal: AbortSignal): Promise<string>;
  talk(hub: string, cameraId: string): CameraTalkPort | undefined;
}

export interface CameraStreamingContext {
  readonly hub: string;
  readonly streams: CameraStreamPort;
}

export interface CameraHttpViewer {
  request(
    input: { method: 'GET' | 'POST' | 'PATCH'; path: string; data?: Record<string, unknown> },
    signal?: AbortSignal,
  ): Promise<unknown>;
  clear(): void;
}

export type DemoCameraPreviewResolver = (demoScene: string | undefined, index?: number) => string;

export type CameraQrEncoder = (payload: string | undefined) => HomeKitBridgeQrSvg | undefined;

export interface CameraPlaybackSpec {
  readonly original: boolean;
  readonly startSeconds: number;
  readonly seekRevision: number;
  readonly attempt: number;
}

export interface CameraModalVideoProps {
  readonly id: string;
  readonly cameraId: string;
  readonly hub: string;
  readonly recording?: CameraEvent;
  readonly spec: CameraPlaybackSpec;
  readonly playing: boolean;
  readonly muted: boolean;
  readonly fill: boolean;
  readonly onAudioState: HostVideoProps['onAudioState'];
  readonly onLoadedData: () => void;
  readonly onPlaying: () => void;
  readonly onTimeUpdate?: (event: HostVideoEvent) => void;
  readonly onEnded: () => void;
  readonly onError: () => void;
}

export type CameraModalVideoRenderer = (props: CameraModalVideoProps) => ReactNode;

export interface CameraClientApi {
  reconnect(cameraId: string): CameraReconnectPort;
  setSpotlight(cameraId: string, entityId: string, value: CameraSpotlightCommand): Promise<void>;
  availability(): Promise<CameraServiceAvailability>;
  historyPage(cameraId: string, query: CameraEventsQuery): Promise<CameraHistoryPage>;
  listEvents(cameraId: string, query: CameraEventsQuery): Promise<CameraEvent[]>;
  recordedDays(cameraId: string, month: string): Promise<readonly string[]>;
  loadSettings(cameraId: string): Promise<CameraDeviceConfig | undefined>;
  patchSettings(
    cameraId: string,
    patch: Partial<Pick<CameraDeviceConfig, 'enabled' | 'motionDetection'>>,
  ): Promise<void>;
  startManualRecording(cameraId: string): Promise<CameraEvent | undefined>;
  prepareRecording(eventId: string): Promise<void>;
  setOperatingControl(
    cameraId: string,
    control: 'indicator' | 'nightVision',
    entityId: string,
    value: boolean,
  ): Promise<void>;
  setHomeKit(
    cameraId: string,
    enabled: boolean,
    processor?: string,
  ): Promise<CameraHomeKitStatus | undefined>;
  startHomeKitPairing(cameraId: string): Promise<{
    readonly paired: boolean;
    readonly code?: string;
    readonly setupUri?: string;
    readonly expiresAt?: number;
  }>;
  closeHomeKitPairing(cameraId: string): Promise<void>;
  resetHomeKitPairing(cameraId: string): Promise<void>;
  clear(): void;
}
