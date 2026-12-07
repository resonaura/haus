/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { useCallback, useRef, useState } from 'react';
import { MEDIA_API_PATHS, type PhysicalMediaDevice } from '@haus/core/media';
import type { AirPlayPairingPromptState, AirPlayPairingUiControl } from '@haus/ui/components';
import type { HubMediaRequester } from './route-helpers.js';

export interface ParsedAirPlayPairingTarget {
  readonly deviceId: string;
  readonly deviceName: string;
  readonly host?: string;
  readonly port?: number;
}

const AIRPLAY_PAIR_RE =
  /(?:airplay_pairing_required|airplay_setup_rejected_403):([0-9a-fA-F.:_-]+):(\d{1,5})/;

export function parseAirPlayPairingError(
  message: string,
  devices: readonly PhysicalMediaDevice[],
  candidateDeviceIds: readonly string[],
  sinkErrors?: Readonly<Record<string, string>>,
): ParsedAirPlayPairingTarget | undefined {
  const isAirPlayPairErr =
    message.includes('airplay_pairing_required') ||
    message.includes('airplay2_pair_m2_http_470') ||
    message.includes('airplay2_pair_m4_http_470') ||
    (message.includes('airplay_setup_rejected_403') && message.includes('pair'));
  if (!isAirPlayPairErr) return undefined;

  const match = AIRPLAY_PAIR_RE.exec(message);
  const host = match?.[1];
  const port = match?.[2] ? Number.parseInt(match[2], 10) : undefined;

  const sinkErrorDeviceId = sinkErrors
    ? Object.entries(sinkErrors).find(([, err]) => /airplay|470|pair/i.test(err))?.[0]
    : undefined;
  const byId =
    (sinkErrorDeviceId ? devices.find((d) => d.id === sinkErrorDeviceId) : undefined) ??
    candidateDeviceIds.map((id) => devices.find((d) => d.id === id)).find(Boolean) ??
    (host
      ? devices.find((d) =>
          d.endpoints.some(
            (e) =>
              (e.protocol === 'airplay2' || e.protocol === 'airplay1') &&
              e.addresses.includes(host),
          ),
        )
      : undefined);

  const deviceId =
    byId?.id ??
    sinkErrorDeviceId ??
    candidateDeviceIds[0] ??
    (host ? `airplay:${host}:${port ?? 7000}` : '');
  if (!deviceId && !host) return undefined;
  return {
    deviceId,
    deviceName: byId?.name ?? host ?? 'Apple TV',
    ...(host ? { host } : {}),
    ...(port && port > 0 ? { port } : {}),
  };
}

function formatPairingFailure(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  if (msg.includes('invalid_pin')) {
    return 'Incorrect PIN code. Request a new code on your TV and try again.';
  }
  if (msg.includes('session_expired') || msg.includes('socket_closed')) {
    return 'The pairing code expired on your TV. Click "Request new code" to try again.';
  }
  if (msg.includes('busy')) {
    return 'Apple TV is busy with another pairing prompt. Wait a moment and request a new code.';
  }
  if (msg.includes('max_tries')) {
    return 'Too many incorrect PIN attempts on Apple TV. Wait a moment before retrying.';
  }
  return msg || 'AirPlay pairing failed. Request a new code and try again.';
}

export function useAirPlayPairingController(input: {
  readonly devices: readonly PhysicalMediaDevice[];
  readonly requestHub?: HubMediaRequester;
  readonly clearRouteError: () => void;
}): {
  readonly airplayPairing: AirPlayPairingUiControl;
  readonly handleRouteOrToneError: (
    message: string,
    candidateDeviceIds: readonly string[],
    retryAction: () => void,
    sinkErrors?: Readonly<Record<string, string>>,
  ) => boolean;
} {
  const [prompt, setPrompt] = useState<AirPlayPairingPromptState | undefined>();
  const latestReqRef = useRef(input.requestHub);
  latestReqRef.current = input.requestHub;
  const lastTargetRef = useRef<ParsedAirPlayPairingTarget | undefined>(undefined);
  const pendingRetryRef = useRef<(() => void) | undefined>(undefined);
  const promptRef = useRef<AirPlayPairingPromptState | undefined>(undefined);
  promptRef.current = prompt;

  const beginPairing = useCallback(
    async (target: ParsedAirPlayPairingTarget) => {
      const req = latestReqRef.current;
      if (!req) return;
      lastTargetRef.current = target;
      input.clearRouteError();
      setPrompt({
        deviceId: target.deviceId,
        deviceName: target.deviceName,
        host: target.host,
        port: target.port,
        stage: 'starting',
      });
      try {
        const started = (await req('POST', MEDIA_API_PATHS.airplayPairStart, {
          ...(target.deviceId ? { deviceId: target.deviceId } : {}),
          ...(target.host ? { host: target.host } : {}),
          ...(target.port ? { port: target.port } : {}),
        })) as
          | {
              sessionId?: string;
              deviceId?: string;
              deviceName?: string;
              host?: string;
              port?: number;
            }
          | undefined;
        if (!started?.sessionId) throw new Error('airplay_pairing_start_failed');
        setPrompt({
          sessionId: started.sessionId,
          deviceId: started.deviceId ?? target.deviceId,
          deviceName: started.deviceName ?? target.deviceName,
          host: started.host ?? target.host,
          port: started.port ?? target.port,
          stage: 'awaiting-pin',
        });
      } catch (err) {
        setPrompt({
          deviceId: target.deviceId,
          deviceName: target.deviceName,
          host: target.host,
          port: target.port,
          stage: 'error',
          error: formatPairingFailure(err),
        });
      }
    },
    [input.clearRouteError],
  );

  const handleRouteOrToneError = useCallback(
    (
      message: string,
      candidateDeviceIds: readonly string[],
      retryAction: () => void,
      sinkErrors?: Readonly<Record<string, string>>,
    ): boolean => {
      const target = parseAirPlayPairingError(
        message,
        input.devices,
        candidateDeviceIds,
        sinkErrors,
      );
      if (!target || !latestReqRef.current) return false;
      pendingRetryRef.current = retryAction;
      void beginPairing(target);
      return true;
    },
    [beginPairing, input.devices],
  );

  const onSubmitPin = useCallback(
    (pin: string) => {
      const cur = promptRef.current;
      const req = latestReqRef.current;
      if (!cur?.sessionId || !req) return;
      setPrompt({ ...cur, stage: 'confirming', error: undefined });
      void req('POST', MEDIA_API_PATHS.airplayPairConfirm, {
        sessionId: cur.sessionId,
        pin: pin.trim(),
      })
        .then(() => {
          setPrompt(undefined);
          input.clearRouteError();
          const retry = pendingRetryRef.current;
          pendingRetryRef.current = undefined;
          retry?.();
        })
        .catch((err) => {
          setPrompt({
            ...cur,
            stage: 'error',
            error: formatPairingFailure(err),
          });
        });
    },
    [input.clearRouteError],
  );

  const onRetry = useCallback(() => {
    const target = lastTargetRef.current;
    if (target) void beginPairing(target);
  }, [beginPairing]);

  const onCancel = useCallback(() => {
    const cur = promptRef.current;
    setPrompt(undefined);
    pendingRetryRef.current = undefined;
    if (cur?.sessionId && latestReqRef.current) {
      void latestReqRef
        .current('POST', MEDIA_API_PATHS.airplayPairCancel, {
          sessionId: cur.sessionId,
        })
        .catch(() => undefined);
    }
  }, []);

  return {
    airplayPairing: {
      prompt,
      onSubmitPin,
      onRetry,
      onCancel,
      onStartFromError: lastTargetRef.current ? onRetry : undefined,
    },
    handleRouteOrToneError,
  };
}
