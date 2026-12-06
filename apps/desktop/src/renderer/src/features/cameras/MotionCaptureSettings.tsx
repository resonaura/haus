/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { useRef, useState } from 'react';
import { Box, Text } from '@haus/ui';
import { CameraRecordingSettings } from '@haus/ui/components';
import { Activity, Server, TriangleAlert } from 'lucide-react';
import { message } from '../../hooks/useHaus';
import { activityPlacementNotice } from './activity-assist-status';
import { cameraSettings } from '../../ha/camera-settings';
import { useCameraSettings } from '../../hooks/useCameraSettings';
type Settings = { enabled: boolean; mode: 'objects' | 'motion'; processor?: string };
export function MotionCaptureSettings({ cameraId }: { cameraId: string }) {
  const camera = useCameraSettings(cameraId);
  const settings: Settings = camera?.motionDetection ?? { enabled: false, mode: 'objects' };
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const saving = useRef(false);
  const placement = camera?.motionStatus && activityPlacementNotice(camera.motionStatus);
  const activity = camera?.activity;
  const recordingEnabled = camera?.enabled === true;
  const save = async (next: Settings) => {
    if (saving.current || !window.hausNative) return;
    saving.current = true;
    setPending(true);
    setError('');
    try {
      await cameraSettings.update(cameraId, { motionDetection: next });
    } catch (reason) {
      setError(message(reason));
    } finally {
      saving.current = false;
      setPending(false);
    }
  };
  const saveRecording = async (enabled: boolean) => {
    if (saving.current || !camera || !window.hausNative) return;
    saving.current = true;
    setPending(true);
    setError('');
    try {
      await cameraSettings.update(cameraId, { enabled });
    } catch (reason) {
      setError(message(reason));
    } finally {
      saving.current = false;
      setPending(false);
    }
  };
  return (
    <CameraRecordingSettings
      settingsLoaded={Boolean(camera)}
      recordingEnabled={recordingEnabled}
      activityAssistEnabled={settings.enabled}
      activityAssistMode={settings.mode}
      activityAssistSupported={Boolean(camera?.motionDetection)}
      activityAssistProcessor={settings.processor}
      activityAssistProcessors={camera?.motionStatus?.processors}
      onChangeActivityProcessor={(processor) => void save({ ...settings, processor })}
      pending={pending}
      onSetRecordingEnabled={(value) => void saveRecording(value)}
      onSetActivityAssist={(enabled, mode) => void save({ ...settings, enabled, mode })}
    >
      {activity && (
        <Box className="camera-analysis-placement" role="status" ariaLabel="Camera activity">
          <Activity size={17} aria-hidden="true" />
          <Box>
            <Text semantic="strong">
              {!activity.available
                ? 'Activity unavailable'
                : activity.active
                  ? 'Activity detected'
                  : 'No activity'}
            </Text>
            <Text semantic="p">
              {activity.source === 'assisted'
                ? 'Built-in events and local analysis share one activity sensor.'
                : activity.source === 'native_fallback'
                  ? 'Using the built-in sensor while local analysis is unavailable.'
                  : activity.source === 'analysis_unavailable'
                    ? 'Waiting for fresh analysis; this is not a clear reading.'
                    : 'Using the linked camera sensors.'}
            </Text>
          </Box>
        </Box>
      )}
      {placement && (
        <Box
          className="camera-analysis-placement"
          dataAttrs={{ 'data-warning': placement.warning || undefined }}
          role="note"
        >
          {placement.warning ? (
            <TriangleAlert size={17} aria-hidden="true" />
          ) : (
            <Server size={17} aria-hidden="true" />
          )}
          <Box>
            <Text semantic="strong">{placement.title}</Text>
            <Text semantic="p">{placement.description}</Text>
          </Box>
        </Box>
      )}

      {settings.enabled && (
        <Text size={11} tone="secondary">
          {camera?.motionStatus?.state === 'running' && camera.motionStatus.fresh !== false
            ? `Watching · ${camera.motionStatus.processor ?? 'Home server'}`
            : camera?.motionStatus?.blocked === 'capacity'
              ? 'Waiting for available processing capacity…'
              : camera?.motionStatus?.blocked === 'unsupported'
                ? 'Waiting for a compatible NVR node…'
                : 'Preparing local analysis…'}
        </Text>
      )}
      {camera && !camera.motionDetection && (
        <Text size={11}>Requires the latest Haus recording service.</Text>
      )}
      {error && <Text role="alert">{error}</Text>}
    </CameraRecordingSettings>
  );
}
