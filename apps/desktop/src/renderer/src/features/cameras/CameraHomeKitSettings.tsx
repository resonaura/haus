/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { Text } from '@haus/ui';
import { CameraHomeKitActions, CameraHomeKitCard, cameraHomeKitLabel } from '@haus/ui/components';
import { encodeHomeKitQr } from '../../../../shared/qr';
import { cameraSettings } from '../../ha/camera-settings';
import { useCameraSettings } from '../../hooks/useCameraSettings';
import { serverRequest } from '../servers/server-api';
import type { ServersStatus } from '@haus/core/servers';

type Setup = { code: string; setupUri: string; expiresAt: number };
type Pairing = { paired: true } | (Setup & { paired: false });
export function CameraHomeKitSettings({ cameraId }: { cameraId: string }) {
  const camera = useCameraSettings(cameraId);
  const settings = camera?.homekit;
  const [servers, setServers] = useState<ServersStatus['servers']>([]);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [pairing, setPairing] = useState<Setup>();
  const paired = settings?.paired ?? settings?.state === 'paired';
  const qr = useMemo(() => encodeHomeKitQr(pairing?.setupUri), [pairing?.setupUri]);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    void serverRequest<ServersStatus>('GET', '/api/servers')
      .then((value) => {
        if (mounted.current)
          setServers(value.servers.filter((server) => server.roles?.includes('stream')));
      })
      .catch(() => {});
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    if (!pairing) return;
    const timer = setTimeout(
      () => setPairing(undefined),
      Math.max(0, pairing.expiresAt - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [pairing]);
  useEffect(() => {
    if (paired || !settings?.enabled) setPairing(undefined);
  }, [paired, settings?.enabled]);
  useEffect(() => {
    if (!settings?.enabled && !paired) return;
    const refresh = () => {
      if (document.visibilityState === 'visible') void cameraSettings.refresh(true).catch(() => {});
    };
    const timer = window.setInterval(refresh, 2500);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [settings?.enabled, paired]);
  const save = async (enabled: boolean, processor = settings?.processor ?? 'auto') => {
    setPending(true);
    setError('');
    setPairing(undefined);
    try {
      const next = await serverRequest<{ paired?: boolean; state?: string }>(
        'POST',
        `/api/cameras/${cameraId}/homekit`,
        { enabled, processor },
      );
      await cameraSettings.refresh(true);
      const isPaired = next?.paired === true || next?.state === 'paired' || paired;
      if (enabled && !isPaired) {
        const pairValue = await serverRequest<Pairing>(
          'POST',
          `/api/cameras/${cameraId}/homekit/pair`,
          {},
        ).catch(() => undefined);
        if (mounted.current && pairValue && !pairValue.paired) setPairing(pairValue);
        await cameraSettings.refresh(true);
      }
    } catch (reason) {
      if (mounted.current)
        setError(
          reason instanceof Error ? reason.message : 'Apple Home settings could not be saved.',
        );
    } finally {
      if (mounted.current) setPending(false);
    }
  };
  const pair = async () => {
    setPending(true);
    setError('');
    try {
      const value = await serverRequest<Pairing>(
        'POST',
        `/api/cameras/${cameraId}/homekit/pair`,
        {},
      );
      if (mounted.current) setPairing(value.paired ? undefined : value);
      await cameraSettings.refresh(true);
    } catch (reason) {
      if (mounted.current)
        setError(reason instanceof Error ? reason.message : 'Pairing could not start.');
    } finally {
      if (mounted.current) setPending(false);
    }
  };
  const manage = async (action: 'close' | 'reset') => {
    setPending(true);
    setError('');
    try {
      await serverRequest('POST', `/api/cameras/${cameraId}/homekit/${action}`, {});
      if (mounted.current) {
        setPairing(undefined);
      }
      await cameraSettings.refresh(true);
    } catch (reason) {
      if (mounted.current)
        setError(
          reason instanceof Error ? reason.message : 'Apple Home pairing could not be changed.',
        );
    } finally {
      if (mounted.current) setPending(false);
    }
  };
  return (
    <CameraHomeKitCard
      enabled={settings?.enabled ?? false}
      loaded={Boolean(settings)}
      pending={pending}
      status={cameraHomeKitLabel(
        settings?.enabled === true,
        paired === true,
        settings?.state,
        Boolean(pairing),
      )}
      onToggle={(enabled) => void save(enabled)}
    >
      {(settings?.enabled || paired) && (
        <CameraHomeKitActions
          paired={paired}
          state={settings?.state}
          message={settings?.message}
          prebufferReady={settings?.prebufferReady}
          processorName={settings?.processorName}
          processor={settings?.processor}
          processorOptions={[
            { value: 'auto', label: 'NVR automatically · follow Live priorities' },
            ...servers.map((server) => ({
              value: server.managedId ?? server.id,
              label: server.name,
            })),
            { value: 'home', label: 'Haus Hub · uses local CPU' },
          ]}
          code={pairing?.code}
          qr={qr}
          pending={pending}
          onChangeProcessor={settings?.enabled ? (next) => void save(true, next) : undefined}
          onPair={() => void pair()}
          onStopPairing={settings?.pairingManagement ? () => void manage('close') : undefined}
          onReset={settings?.pairingManagement ? () => void manage('reset') : undefined}
        />
      )}
      {error && (
        <Text tone="critical" role="alert">
          {error}
        </Text>
      )}
    </CameraHomeKitCard>
  );
}
