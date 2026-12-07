/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  MEDIA_API_PATHS,
  type CalibrationCaptureMode,
  type CalibrationSessionSnapshot,
  type PlaybackModeId,
} from '@haus/core/media';
import type {
  BluetoothAudioUiState,
  GroupSyncUiTelemetry,
  HubPhysicalAudioDeviceChoice,
  UniversalMediaWorkspaceProps,
} from '@haus/ui/components';
import { encodeQrPayload } from '../qr.js';
import { runDesktopMicCalibration } from './desktop-calibration.js';

type HubRequester = (
  method: 'GET' | 'POST' | 'PATCH',
  path: string,
  body?: Record<string, unknown>,
) => Promise<unknown>;

/**
 * Manages live route synchronization telemetry, playback modes, manual lip-sync offsets,
 * distributed Bluetooth audio state, and cross-device QR/deep-link calibration sessions
 * for Electron and GPUIX desktop clients.
 */
export function useMediaSyncBluetoothCalibration(options: {
  readonly activeRouteId?: string;
  readonly requestHub?: HubRequester;
  readonly onError: (err: unknown) => void;
}): Pick<
  UniversalMediaWorkspaceProps,
  | 'syncTelemetry'
  | 'selectedPlaybackMode'
  | 'onChangePlaybackMode'
  | 'onAdjustManualOffset'
  | 'bluetoothState'
  | 'bluetoothScanning'
  | 'onRefreshBluetooth'
  | 'onToggleBluetoothScan'
  | 'onPairBluetooth'
  | 'onConnectBluetooth'
  | 'onDisconnectBluetooth'
  | 'onForgetBluetooth'
  | 'onToggleBluetoothReceiver'
  | 'onOpenBluetoothPairingWindow'
  | 'calibrationSession'
  | 'calibrationQr'
  | 'onStartCalibration'
  | 'onCancelCalibration'
  | 'physicalOutputs'
> {
  const reqRef = useRef(options.requestHub);
  reqRef.current = options.requestHub;
  const errRef = useRef(options.onError);
  errRef.current = options.onError;

  const [syncTelemetry, setSyncTelemetry] = useState<GroupSyncUiTelemetry | undefined>();
  const [playbackMode, setPlaybackMode] = useState<PlaybackModeId>('automatic');
  const [bluetoothState, setBluetoothState] = useState<BluetoothAudioUiState | undefined>();
  const [bluetoothScanning, setBluetoothScanning] = useState(false);
  const [calibrationSession, setCalibrationSession] = useState<
    CalibrationSessionSnapshot | undefined
  >();
  const [physicalOutputs, setPhysicalOutputs] = useState<
    readonly HubPhysicalAudioDeviceChoice[] | undefined
  >();
  const desktopCalAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      desktopCalAbortRef.current?.abort();
      desktopCalAbortRef.current = null;
    };
  }, []);

  // Poll live sync telemetry while an audio route is active
  useEffect(() => {
    const routeId = options.activeRouteId;
    if (!routeId || !reqRef.current) {
      setSyncTelemetry(undefined);
      return;
    }
    let cancelled = false;
    const poll = () => {
      void reqRef
        .current?.('GET', MEDIA_API_PATHS.routeSync(routeId))
        .then((res) => {
          if (!cancelled && res && typeof res === 'object') {
            const snap = res as GroupSyncUiTelemetry;
            setSyncTelemetry(snap);
            if (snap.playbackMode) setPlaybackMode(snap.playbackMode);
          }
        })
        .catch(() => undefined);
    };
    poll();
    const timer = setInterval(poll, 2500);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [options.activeRouteId]);

  const refreshBluetooth = useCallback(() => {
    if (!reqRef.current) return;
    void reqRef
      .current('GET', MEDIA_API_PATHS.bluetooth)
      .then((res) => {
        if (res && typeof res === 'object') {
          setBluetoothState(res as BluetoothAudioUiState);
        }
      })
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    if (!options.requestHub) return;
    refreshBluetooth();
    let cancelled = false;
    void options
      .requestHub('GET', MEDIA_API_PATHS.physicalOutputs)
      .then((res) => {
        if (cancelled || !res || typeof res !== 'object') return;
        const raw = (res as { outputs?: unknown }).outputs;
        if (!Array.isArray(raw)) return;
        const choices: HubPhysicalAudioDeviceChoice[] = [];
        for (const item of raw) {
          if (!item || typeof item !== 'object') continue;
          const entry = item as {
            id?: unknown;
            name?: unknown;
            isDefault?: unknown;
            kind?: unknown;
            maxChannels?: unknown;
          };
          if (entry.kind === 'capture') continue;
          if (typeof entry.id === 'string' && typeof entry.name === 'string') {
            choices.push({
              id: entry.id,
              label: entry.isDefault ? `${entry.name} (Default)` : entry.name,
              isDefault: Boolean(entry.isDefault),
              ...(typeof entry.maxChannels === 'number' ? { maxChannels: entry.maxChannels } : {}),
            });
          }
        }
        if (choices.length > 0) setPhysicalOutputs(choices);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [options.requestHub, refreshBluetooth]);

  // Live poll calibration session progress so desktop stays synchronized with phone browser/app
  useEffect(() => {
    const sessionId = calibrationSession?.sessionId;
    if (
      !sessionId ||
      !reqRef.current ||
      calibrationSession.stage === 'completed' ||
      calibrationSession.stage === 'cancelled' ||
      calibrationSession.stage === 'failed'
    ) {
      return;
    }
    let cancelled = false;
    const timer = setInterval(() => {
      void reqRef
        .current?.('GET', MEDIA_API_PATHS.calibrationSession(sessionId))
        .then((res) => {
          if (!cancelled && res && typeof res === 'object') {
            setCalibrationSession(res as CalibrationSessionSnapshot);
          }
        })
        .catch(() => undefined);
    }, 1000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [calibrationSession?.sessionId, calibrationSession?.stage]);

  const calibrationQr = useMemo(() => {
    if (!calibrationSession) return undefined;
    const url =
      calibrationSession.captureMode === 'mobile-app'
        ? calibrationSession.deepLinkUrl
        : calibrationSession.browserUrl;
    return encodeQrPayload(url);
  }, [calibrationSession]);

  return {
    syncTelemetry,
    selectedPlaybackMode: playbackMode,
    onChangePlaybackMode: (mode) => {
      setPlaybackMode(mode);
      if (options.activeRouteId && reqRef.current) {
        void reqRef
          .current('POST', MEDIA_API_PATHS.routeSyncMode(options.activeRouteId), { mode })
          .then((res) => {
            if (res && typeof res === 'object') setSyncTelemetry(res as GroupSyncUiTelemetry);
          })
          .catch(errRef.current);
      }
    },
    onAdjustManualOffset: (deviceId, offsetMs) => {
      if (!options.activeRouteId || !reqRef.current) return;
      void reqRef
        .current('POST', MEDIA_API_PATHS.routeSyncOffset(options.activeRouteId), {
          deviceId,
          offsetMs,
        })
        .then((res) => {
          if (res && typeof res === 'object') setSyncTelemetry(res as GroupSyncUiTelemetry);
        })
        .catch(errRef.current);
    },
    bluetoothState,
    bluetoothScanning,
    onRefreshBluetooth: refreshBluetooth,
    onToggleBluetoothScan: (adapterId, enabled) => {
      setBluetoothScanning(enabled);
      if (!reqRef.current) return;
      void reqRef
        .current('POST', MEDIA_API_PATHS.bluetoothScan, { adapterId, enabled })
        .then(refreshBluetooth)
        .catch(errRef.current);
    },
    onPairBluetooth: (adapterId, address) => {
      if (!reqRef.current) return;
      void reqRef
        .current('POST', MEDIA_API_PATHS.bluetoothPair, { adapterId, address, trust: true })
        .then(refreshBluetooth)
        .catch(errRef.current);
    },
    onConnectBluetooth: (adapterId, address) => {
      if (!reqRef.current) return;
      void reqRef
        .current('POST', MEDIA_API_PATHS.bluetoothConnect, { adapterId, address })
        .then(refreshBluetooth)
        .catch(errRef.current);
    },
    onDisconnectBluetooth: (adapterId, address) => {
      if (!reqRef.current) return;
      void reqRef
        .current('POST', MEDIA_API_PATHS.bluetoothDisconnect, { adapterId, address })
        .then(refreshBluetooth)
        .catch(errRef.current);
    },
    onForgetBluetooth: (adapterId, address) => {
      if (!reqRef.current) return;
      void reqRef
        .current('POST', MEDIA_API_PATHS.bluetoothForget, { adapterId, address })
        .then(refreshBluetooth)
        .catch(errRef.current);
    },
    onToggleBluetoothReceiver: (enabled) => {
      if (!reqRef.current) return;
      void reqRef
        .current('POST', MEDIA_API_PATHS.bluetoothReceiver, { enabled })
        .then(refreshBluetooth)
        .catch(errRef.current);
    },
    onOpenBluetoothPairingWindow: () => {
      if (!reqRef.current) return;
      void reqRef
        .current('POST', MEDIA_API_PATHS.bluetoothReceiverDiscoverable, { timeoutSec: 60 })
        .then(refreshBluetooth)
        .catch(errRef.current);
    },
    calibrationSession,
    calibrationQr,
    ...(physicalOutputs ? { physicalOutputs } : {}),
    onStartCalibration: (mode: CalibrationCaptureMode, deviceIds?: readonly string[]) => {
      if (!reqRef.current) return;
      desktopCalAbortRef.current?.abort();
      desktopCalAbortRef.current = null;
      const req = reqRef.current;
      void req('POST', MEDIA_API_PATHS.calibrationSessions, {
        captureMode: mode,
        ...(options.activeRouteId ? { routeId: options.activeRouteId } : {}),
        ...(deviceIds && deviceIds.length > 0 ? { deviceIds: [...deviceIds] } : {}),
      })
        .then((res) => {
          if (res && typeof res === 'object') {
            const snap = res as CalibrationSessionSnapshot;
            setCalibrationSession(snap);
            if (mode === 'desktop-mic') {
              const abort = new AbortController();
              desktopCalAbortRef.current = abort;
              void runDesktopMicCalibration({
                session: snap,
                requestHub: req,
                signal: abort.signal,
                onUpdate: setCalibrationSession,
              }).catch((err: unknown) => {
                if (!abort.signal.aborted) errRef.current(err);
              });
            }
          }
        })
        .catch(errRef.current);
    },
    onCancelCalibration: () => {
      desktopCalAbortRef.current?.abort();
      desktopCalAbortRef.current = null;
      const id = calibrationSession?.sessionId;
      setCalibrationSession(undefined);
      if (id && reqRef.current) {
        void reqRef
          .current('POST', MEDIA_API_PATHS.calibrationCancel(id), {
            reason: 'cancelled_from_desktop',
          })
          .catch(() => undefined);
      }
    },
  };
}
