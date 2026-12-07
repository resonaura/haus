/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useEffect, useMemo, useState } from 'react';
import type { Preferences } from '@haus/core/preferences';
import {
  cameraSpotlightCommand,
  toggleAppVisibilityPatch,
  toggleHomeVisibilityPatch,
  type CameraDeviceConfig,
  type CameraHomeKitStatus,
  type CameraSpotlightCommand,
} from '@haus/core/transport';
import {
  projectUniversalMediaFromSnapshot,
  resolveCameraTalkbackDestination,
} from '@haus/ha/media';
import type { HassEntity, Snapshot } from '@haus/ha/types';
import { cameraControls } from '@haus/ha/view/controls/camera';
import type { HausAccessory } from '@haus/ha/view/types';
import {
  CameraSettingsPanel,
  cameraHomeKitLabel,
  type HomeKitBridgeQrSvg,
} from '@haus/ui/components';
import { availableAction, type DeviceControl } from '@haus/ha/view/home/actions';

export interface CameraSettingsApi {
  loadSettings(cameraId: string): Promise<CameraDeviceConfig | undefined>;
  patchSettings(
    cameraId: string,
    patch: Partial<Pick<CameraDeviceConfig, 'enabled' | 'motionDetection'>>,
  ): Promise<void>;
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
  setSpotlight(cameraId: string, entityId: string, command: CameraSpotlightCommand): Promise<void>;
}

const DEMO_SETUP_URI = 'X-HM://00718SP1QHAUS';
const DEMO_SETUP_CODE = '031-45-154';

const PROCESSOR_OPTIONS = [
  { value: 'auto', label: 'NVR automatically · follow Live priorities' },
  { value: 'home', label: 'Haus Hub · uses local CPU' },
] as const;

export function CameraSettingsTabContent({
  cameraId,
  title,
  cameraEntity,
  cameraAccessory,
  roomName,
  snapshot,
  preferences,
  allAccessories,
  relatedEntities,
  demo,
  settings,
  onSettingsChange,
  cameraApi,
  encodeQr,
  onControl,
  onPreferencesPatch,
}: {
  readonly cameraId: string;
  readonly title: string;
  readonly cameraEntity: HassEntity;
  readonly cameraAccessory?: HausAccessory;
  readonly roomName?: string;
  readonly snapshot: Snapshot;
  readonly preferences: Preferences;
  readonly allAccessories: readonly HausAccessory[];
  readonly relatedEntities: readonly HassEntity[];
  readonly demo?: boolean;
  readonly settings?: CameraDeviceConfig;
  readonly onSettingsChange: (
    next:
      | CameraDeviceConfig
      | ((prev: CameraDeviceConfig | undefined) => CameraDeviceConfig | undefined),
  ) => void;
  readonly cameraApi?: CameraSettingsApi;
  readonly encodeQr?: (setupUri: string | undefined) => HomeKitBridgeQrSvg | undefined;
  readonly onControl: DeviceControl;
  readonly onPreferencesPatch?: (patch: Partial<Preferences>) => void;
}) {
  const [pairing, setPairing] = useState<{
    readonly code: string;
    readonly setupUri?: string;
    readonly expiresAt?: number;
  }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const homekitConfig = settings?.homekit ?? {
    enabled: false,
    processor: 'auto',
    state: 'off' as const,
    recording: false,
    prebufferReady: false,
    talkback: false,
    paired: false,
    pairingManagement: true,
  };
  const paired = homekitConfig.paired ?? homekitConfig.state === 'paired';
  const pairingQr = useMemo(
    () => (encodeQr ? encodeQr(pairing?.setupUri) : undefined),
    [encodeQr, pairing?.setupUri],
  );
  const mediaProjection = useMemo(
    () => projectUniversalMediaFromSnapshot(snapshot, preferences),
    [preferences, snapshot],
  );
  const talkbackDestination = useMemo(
    () => resolveCameraTalkbackDestination(cameraId, preferences),
    [cameraId, preferences],
  );

  useEffect(() => {
    if (paired || !homekitConfig.enabled) setPairing(undefined);
  }, [paired, homekitConfig.enabled]);

  useEffect(() => {
    if (
      demo ||
      !cameraApi ||
      (!homekitConfig.enabled && !paired && !settings?.motionDetection?.enabled)
    ) {
      return;
    }
    const timer = setInterval(() => {
      void cameraApi
        .loadSettings(cameraId)
        .then((updated) => {
          if (updated) onSettingsChange(updated);
        })
        .catch(() => undefined);
    }, 2500);
    return () => clearInterval(timer);
  }, [
    demo,
    cameraApi,
    cameraId,
    homekitConfig.enabled,
    paired,
    settings?.motionDetection?.enabled,
    onSettingsChange,
  ]);

  const operatingIds = new Set(
    Object.values(settings?.operating ?? {})
      .filter((entry): entry is NonNullable<typeof entry> => Boolean(entry))
      .map((entry) => entry.id),
  );
  const spotlight = settings?.spotlight;
  const secondaryItems = cameraControls(
    cameraId,
    title,
    relatedEntities,
    operatingIds,
    (id, intent, value) => Boolean(availableAction(snapshot, id, intent, value)),
    spotlight,
  );

  const refreshSettings = async () => {
    if (!cameraApi) return undefined;
    const updated = await cameraApi.loadSettings(cameraId);
    if (updated) onSettingsChange(updated);
    return updated;
  };

  const runTask = (task: () => Promise<void>, fallbackMessage: string, onRollback?: () => void) => {
    setBusy(true);
    setError('');
    void task()
      .catch((err: unknown) => {
        onRollback?.();
        setError(err instanceof Error ? err.message : fallbackMessage);
      })
      .finally(() => setBusy(false));
  };

  const indicatorId = settings?.operating?.indicator?.id;
  const nightVisionId = settings?.operating?.nightVision?.id;
  const canManageHomeKit = Boolean(demo || cameraApi);
  const statusLabel = cameraHomeKitLabel(
    homekitConfig.enabled,
    paired,
    homekitConfig.state,
    Boolean(pairing),
  );

  const applyHomeKit = (enabled: boolean, processor = homekitConfig.processor || 'auto') => {
    if (demo) {
      onSettingsChange((prev) =>
        prev
          ? {
              ...prev,
              homekit: {
                ...homekitConfig,
                enabled,
                processor,
                state: enabled ? (paired ? 'paired' : 'pairing') : 'off',
              },
            }
          : prev,
      );
      setPairing(
        enabled && !paired ? { code: DEMO_SETUP_CODE, setupUri: DEMO_SETUP_URI } : undefined,
      );
      return;
    }
    if (!cameraApi) return;
    const previous = settings;
    setPairing(undefined);
    onSettingsChange((prev) =>
      prev
        ? {
            ...prev,
            homekit: {
              ...homekitConfig,
              enabled,
              processor,
              state: enabled ? 'waiting' : 'off',
            },
          }
        : prev,
    );
    runTask(
      async () => {
        const direct = await cameraApi.setHomeKit(cameraId, enabled, processor);
        const refreshed = await refreshSettings();
        const latestHk = refreshed?.homekit ?? direct;
        if (direct && !refreshed) {
          onSettingsChange((prev) => (prev ? { ...prev, homekit: direct } : prev));
        }
        if (enabled && !(latestHk?.paired ?? latestHk?.state === 'paired')) {
          try {
            const pairRes = await cameraApi.startHomeKitPairing(cameraId);
            if (!pairRes.paired && pairRes.code) {
              setPairing({
                code: pairRes.code,
                setupUri: pairRes.setupUri,
                expiresAt: pairRes.expiresAt,
              });
            }
            await refreshSettings();
          } catch (pairErr: unknown) {
            setError(
              pairErr instanceof Error
                ? pairErr.message
                : 'Enabled Apple Home, but pairing could not start yet.',
            );
          }
        }
      },
      'Failed to update Apple Home.',
      () => {
        if (previous) onSettingsChange(previous);
      },
    );
  };

  return (
    <CameraSettingsPanel
      settingsLoaded={Boolean(settings)}
      recordingEnabled={settings?.enabled === true}
      activityAssistEnabled={settings?.motionDetection?.enabled === true}
      activityAssistMode={settings?.motionDetection?.mode ?? 'objects'}
      activityAssistSupported={Boolean(settings?.motionDetection)}
      activityAssistProcessor={settings?.motionDetection?.processor}
      activityAssistProcessors={settings?.motionStatus?.processors}
      activityAssistStatus={
        settings?.motionStatus
          ? settings.motionStatus.fresh
            ? `Watching · ${settings.motionStatus.processor}`
            : `Waiting · ${settings.motionStatus.processor ?? 'available capacity'}`
          : undefined
      }
      onChangeActivityProcessor={(processor) => {
        if (!settings?.motionDetection) return;
        const motionDetection = { ...settings.motionDetection, processor };
        if (demo) {
          onSettingsChange({ ...settings, motionDetection });
          return;
        }
        if (cameraApi) {
          runTask(
            () =>
              cameraApi
                .patchSettings(cameraId, { motionDetection })
                .then(() => void refreshSettings()),
            'Failed to change analysis processor.',
          );
        }
      }}
      indicatorLight={settings?.operating?.indicator}
      nightVision={settings?.operating?.nightVision}
      homekitEnabled={homekitConfig.enabled === true}
      homekitStatusText={statusLabel}
      homekitState={homekitConfig.state}
      homekitMessage={homekitConfig.message}
      homekitPrebufferReady={homekitConfig.prebufferReady}
      homekitProcessorName={homekitConfig.processorName}
      homekitProcessor={homekitConfig.processor}
      homekitProcessorOptions={PROCESSOR_OPTIONS}
      homekitPaired={paired}
      pairingCode={pairing?.code}
      pairingQr={pairingQr}
      pending={busy}
      error={error}
      hiddenHome={preferences.hiddenHome.includes(cameraId)}
      hiddenApp={preferences.hiddenApp.includes(cameraId)}
      relatedControls={secondaryItems}
      talkbackDestination={talkbackDestination}
      talkbackHubOptions={mediaProjection.talkbackHubOptions}
      talkbackSpeakerOptions={mediaProjection.talkbackSpeakerOptions}
      onChangeTalkbackDestination={
        onPreferencesPatch
          ? (next) =>
              onPreferencesPatch({
                cameraTalkbackTargets: {
                  ...preferences.cameraTalkbackTargets,
                  [cameraId]: next,
                },
              })
          : undefined
      }
      metadata={[
        { label: 'Haus ID', value: cameraAccessory?.hausId ?? '—', mono: true },
        { label: 'Entity', value: cameraId, mono: true },
        { label: 'Room', value: roomName ?? 'Unassigned' },
        { label: 'State', value: cameraEntity.state },
      ]}
      onSetRecordingEnabled={(enabled) => {
        if (demo) {
          onSettingsChange((prev) => (prev ? { ...prev, enabled } : prev));
          return;
        }
        if (!cameraApi) return;
        runTask(
          () => cameraApi.patchSettings(cameraId, { enabled }).then(() => void refreshSettings()),
          'Failed to save recording policy.',
        );
      }}
      onSetActivityAssist={(enabled, mode) => {
        if (demo) {
          onSettingsChange((prev) =>
            prev ? { ...prev, motionDetection: { ...prev.motionDetection, enabled, mode } } : prev,
          );
          return;
        }
        if (!cameraApi) return;
        runTask(
          () =>
            cameraApi
              .patchSettings(cameraId, {
                motionDetection: { ...settings?.motionDetection, enabled, mode },
              })
              .then(() => void refreshSettings()),
          'Failed to update activity assist.',
        );
      }}
      onToggleIndicator={
        cameraApi && indicatorId
          ? (value) =>
              runTask(
                () =>
                  cameraApi
                    .setOperatingControl(cameraId, 'indicator', indicatorId, value)
                    .then(() => void refreshSettings()),
                'Failed to update indicator.',
              )
          : undefined
      }
      onToggleNightVision={
        cameraApi && nightVisionId
          ? (value) =>
              runTask(
                () =>
                  cameraApi
                    .setOperatingControl(cameraId, 'nightVision', nightVisionId, value)
                    .then(() => void refreshSettings()),
                'Failed to update night vision.',
              )
          : undefined
      }
      onToggleHomeKit={canManageHomeKit ? (enabled) => applyHomeKit(enabled) : undefined}
      onChangeHomeKitProcessor={
        canManageHomeKit ? (processor) => applyHomeKit(true, processor) : undefined
      }
      onPairHomeKit={
        canManageHomeKit
          ? () => {
              if (demo) {
                setPairing({ code: DEMO_SETUP_CODE, setupUri: DEMO_SETUP_URI });
                return;
              }
              if (!cameraApi) return;
              runTask(async () => {
                const res = await cameraApi.startHomeKitPairing(cameraId);
                setPairing(
                  res.paired || !res.code
                    ? undefined
                    : { code: res.code, setupUri: res.setupUri, expiresAt: res.expiresAt },
                );
                await refreshSettings();
              }, 'Failed to pair Apple Home.');
            }
          : undefined
      }
      onStopHomeKitPairing={
        canManageHomeKit
          ? () => {
              if (demo) {
                setPairing(undefined);
                return;
              }
              if (!cameraApi) return;
              runTask(async () => {
                await cameraApi.closeHomeKitPairing(cameraId);
                setPairing(undefined);
                await refreshSettings();
              }, 'Failed to stop Apple Home pairing.');
            }
          : undefined
      }
      onResetHomeKit={
        canManageHomeKit
          ? () => {
              if (demo) {
                setPairing(undefined);
                onSettingsChange((prev) =>
                  prev
                    ? { ...prev, homekit: { ...homekitConfig, paired: false, state: 'waiting' } }
                    : prev,
                );
                return;
              }
              if (!cameraApi) return;
              setPairing(undefined);
              runTask(
                () => cameraApi.resetHomeKitPairing(cameraId).then(() => void refreshSettings()),
                'Failed to reset Apple Home pairing.',
              );
            }
          : undefined
      }
      onToggleHomeVisibility={() => {
        if (!onPreferencesPatch) return;
        onPreferencesPatch(toggleHomeVisibilityPatch(cameraId, allAccessories, preferences).patch);
      }}
      onToggleAppVisibility={() => {
        if (!onPreferencesPatch) return;
        onPreferencesPatch(toggleAppVisibilityPatch(cameraId, allAccessories, preferences).patch);
      }}
      onRelatedAction={(id, intent, value) => {
        if (spotlight?.id === id && cameraApi) {
          runTask(async () => {
            await cameraApi.setSpotlight(
              cameraId,
              id,
              cameraSpotlightCommand(spotlight, intent, value),
            );
            await refreshSettings();
          }, 'Failed to update spotlight.');
          return;
        }
        if (availableAction(snapshot, id, intent, value)) onControl(id, intent, value);
      }}
    />
  );
}
