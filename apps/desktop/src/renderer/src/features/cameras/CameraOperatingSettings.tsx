/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { useEffect, useRef, useState } from 'react';
import { Text } from '@haus/ui';
import { CameraLightSettings } from '@haus/ui/components';
import { cameraSettings } from '../../ha/camera-settings';
import { useCameraSettings } from '../../hooks/useCameraSettings';
import { serverRequest } from '../servers/server-api';

export function CameraOperatingSettings({ cameraId }: { cameraId: string }) {
  const camera = useCameraSettings(cameraId);
  const [pending, setPending] = useState<string>();
  const [error, setError] = useState('');
  const hasControls = Boolean(camera?.operating && Object.keys(camera.operating).length);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    if (!hasControls || camera?.homekit?.enabled) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void cameraSettings.refresh(true).catch(() => {});
    }, 2500);
    return () => window.clearInterval(timer);
  }, [hasControls, camera?.homekit?.enabled]);
  const write = async (control: 'indicator' | 'nightVision', entityId: string, value: boolean) => {
    setPending(control);
    setError('');
    try {
      await serverRequest('POST', `/api/cameras/${cameraId}/operating`, {
        control,
        entityId,
        value,
      });
      await cameraSettings.refresh(true);
    } catch (reason) {
      if (mounted.current) {
        setError(
          reason instanceof Error ? reason.message : 'Could not change this camera setting.',
        );
        void cameraSettings.refresh(true).catch(() => {});
      }
    } finally {
      if (mounted.current) setPending(undefined);
    }
  };
  if (!camera?.operating || !Object.keys(camera.operating).length) return null;
  const { indicator, nightVision } = camera.operating;
  return (
    <>
      <CameraLightSettings
        indicatorLight={indicator}
        nightVision={nightVision}
        pending={Boolean(pending)}
        onToggleIndicator={
          indicator ? (value) => void write('indicator', indicator.id, value) : undefined
        }
        onToggleNightVision={
          nightVision ? (value) => void write('nightVision', nightVision.id, value) : undefined
        }
      />
      {error && <Text role="alert">{error}</Text>}
    </>
  );
}
