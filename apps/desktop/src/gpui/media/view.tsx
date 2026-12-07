/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ConnectedMediaCategoryBanner,
  ConnectedUniversalMediaView,
  type ClientMediaProps,
  type ClientSystemAudioProps,
} from '@haus/client/media';
import { hasNativeSystemAudio } from '@haus/core/media';
import type { ManagementPort } from '@haus/core/transport';
import {
  createDesktopSystemAudioLifecycle,
  startDesktopSystemAudioCoordinator,
} from '@haus/media/system-audio';
import { encodeQrPayload } from '@haus/client/qr';
import type { SystemDriverUiStatus } from '@haus/ui/components';

export type GpuiMediaProps = Omit<ClientMediaProps, 'encodeQr' | 'systemAudio'>;

function useDesktopSystemAudioDriver(management?: ManagementPort): ClientSystemAudioProps {
  const lifecycle = useMemo(() => createDesktopSystemAudioLifecycle(), []);
  const [driverStatus, setDriverStatus] = useState<SystemDriverUiStatus | undefined>();
  const [ownsSystemAudioPicker, setOwnsSystemAudioPicker] = useState(false);
  const [activeRouteId, setActiveRouteId] = useState<string | undefined>();

  useEffect(() => {
    let cancelled = false;
    let disposeCoord: (() => Promise<void>) | undefined;
    void startDesktopSystemAudioCoordinator(lifecycle, (snap) => {
      if (cancelled) return;
      setDriverStatus((cur) => {
        if (cur?.state === 'installing') return cur;
        if (
          cur?.lastError &&
          cur.coreAudioPresent === snap.coreAudioPresent &&
          cur.isDefaultOutput === snap.isDefaultOutput
        ) {
          return cur;
        }
        return snap.isDefaultOutput && cur?.capture ? { ...snap, capture: cur.capture } : snap;
      });
    })
      .then((coord) => {
        if (cancelled) {
          void coord.dispose();
          return;
        }
        disposeCoord = coord.dispose;
        setOwnsSystemAudioPicker(coord.ownsPicker);
        setDriverStatus(coord.initialStatus);
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setDriverStatus({
            platform: process.platform,
            state: 'degraded',
            coreAudioPresent: false,
            isDefaultOutput: false,
            lastError: err instanceof Error ? err.message : String(err),
          });
        }
      });
    return () => {
      cancelled = true;
      void disposeCoord?.();
    };
  }, [lifecycle]);

  const setDriverError = useCallback((err: unknown) => {
    const msg = err instanceof Error ? err.message : String(err);
    setDriverStatus((cur) => ({
      platform: cur?.platform ?? process.platform,
      state: 'degraded',
      coreAudioPresent: cur?.coreAudioPresent ?? false,
      isDefaultOutput: cur?.isDefaultOutput ?? false,
      lastError: msg,
      capture: undefined,
    }));
  }, []);

  useEffect(() => {
    if (!activeRouteId || !driverStatus?.isDefaultOutput || !management) return;
    if (!hasNativeSystemAudio(management)) {
      setDriverError(new Error('Native system audio host is unavailable.'));
      return;
    }
    return management.startSystemAudio(activeRouteId, setDriverError, (capture) => {
      setDriverStatus((current) =>
        current ? { ...current, capture, lastError: undefined } : current,
      );
    });
  }, [activeRouteId, driverStatus?.isDefaultOutput, management, setDriverError]);

  return {
    systemDriverStatus: driverStatus,
    firstTimeHausAudioPrompt: Boolean(ownsSystemAudioPicker && driverStatus?.isDefaultOutput),
    onActiveRouteChange: setActiveRouteId,
    onInstallSystemDriver: async () => {
      setDriverStatus((cur) => ({
        platform: cur?.platform ?? process.platform,
        state: 'installing',
        coreAudioPresent: cur?.coreAudioPresent ?? false,
        isDefaultOutput: cur?.isDefaultOutput ?? false,
      }));
      try {
        setDriverStatus(await lifecycle.installDriver(true));
      } catch (err) {
        setDriverError(err);
      }
    },
    onSelectSystemAudioAsDefault: async () => {
      try {
        setDriverStatus(await lifecycle.switchOsDefaultToHausAudio());
      } catch (err) {
        setDriverError(err);
      }
    },
    restorePreviousOsOutput: async () => {
      try {
        await lifecycle.restorePreviousDefaultOutput();
        setDriverStatus(await lifecycle.probeStatus(false));
      } catch (err) {
        setDriverError(err);
      }
    },
  };
}

export function GpuiUniversalMediaView(props: GpuiMediaProps) {
  const systemAudio = useDesktopSystemAudioDriver(props.management);
  return (
    <ConnectedUniversalMediaView {...props} encodeQr={encodeQrPayload} systemAudio={systemAudio} />
  );
}

export function GpuiMediaCategoryBanner(props: GpuiMediaProps) {
  const systemAudio = useDesktopSystemAudioDriver(props.management);
  return (
    <ConnectedMediaCategoryBanner {...props} encodeQr={encodeQrPayload} systemAudio={systemAudio} />
  );
}
