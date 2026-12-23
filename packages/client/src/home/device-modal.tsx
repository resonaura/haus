/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useEffect, useMemo, useState } from 'react';
import type { Preferences } from '@haus/core/preferences';
import { isRecord } from '@haus/core/record';
import {
  collectHistoryEntities,
  friendlyEntityLabel,
  historyPoints,
  parseHistoryRows,
  separateLightGroupPatch,
  toggleAppVisibilityPatch,
  toggleHomeVisibilityPatch,
} from '@haus/core/transport';
import type { Snapshot } from '@haus/ha/types';
import { demoHistorySamples } from '@haus/ha/ui/demo-history';
import type { RegistryController } from '@haus/ha/ui/registry';
import { DEVICE_FEEDBACK_DELAY_MS } from '@haus/ha/view/pending-feedback';
import type { HausAccessory } from '@haus/ha/view/types';
import { HA_ATTRIBUTE_HISTORY_DOMAINS, type HaHistorySample } from '@haus/ui/charts';
import { rememberedUntil } from '../session/history.js';
import {
  DeviceBrandIcon,
  DeviceDetailTabs,
  DeviceDetailsTab,
  DeviceHistoryPanel,
  DeviceSettingsTab,
  UiIcon,
  parseCssColor,
  useDelayedPending,
  type DeviceDetailTabKey,
  type SecondaryEntityControlItem,
  type StatisticsRequest,
} from '@haus/ui/components';
import { KgxButton, KgxDialog, Row, Stack, Text, useKgxUi, type GlassRimProps } from '@kgx/ui';
import { availableAction, type DeviceControl } from '@haus/ha/view/home/actions';
import { DeviceControls } from './controls.js';
import type { HomeDevice } from './model.js';

export function DeviceDetailsModal({
  device,
  snapshot,
  preferences,
  allAccessories,
  demo,
  disabled,
  canFavorite,
  statistics,
  registry,
  onClose,
  onSelectDevice,
  onControl,
  onFavorite,
  onPreferencesPatch,
  onManage,
}: {
  readonly device: HomeDevice;
  readonly snapshot: Snapshot;
  readonly preferences?: Preferences;
  readonly allAccessories?: readonly HausAccessory[];
  readonly demo?: boolean;
  readonly disabled: boolean;
  readonly canFavorite: boolean;
  readonly statistics?: StatisticsRequest;
  readonly registry?: Pick<RegistryController, 'saveRoom' | 'updateEntity'>;
  readonly onClose: () => void;
  readonly onSelectDevice?: (id: string) => void;
  readonly onControl: DeviceControl;
  readonly onFavorite: (id: string, favorite: boolean) => void;
  readonly onPreferencesPatch?: (patch: Partial<Preferences>) => void;
  readonly onManage?: (url: string) => void;
}) {
  const { accessory } = device;
  const { viewport } = useKgxUi();
  const lightGroup = accessory.lightGroup;
  const [tab, setTab] = useState<DeviceDetailTabKey>('controls');
  const [selectedHistoryId, setSelectedHistoryId] = useState('');
  const [days, setDays] = useState<1 | 7>(1);
  const [liveHistory, setLiveHistory] = useState<{
    loading: boolean;
    error: string;
    rawPoints: HaHistorySample[];
    from: number;
    to: number;
    until?: number;
  }>({ loading: false, error: '', rawPoints: [], from: Date.now() - 86_400_000, to: Date.now() });
  const [settingsError, setSettingsError] = useState('');

  const historyEntities = useMemo(
    () => collectHistoryEntities([accessory.state, ...accessory.secondaryEntities]),
    [accessory.state, accessory.secondaryEntities],
  );
  const effectiveHistoryId = historyEntities.some((item) => item.entity_id === selectedHistoryId)
    ? selectedHistoryId
    : (historyEntities[0]?.entity_id ?? '');
  const selectedHistoryEntity = historyEntities.find(
    (item) => item.entity_id === effectiveHistoryId,
  );

  useEffect(() => {
    setTab('controls');
    setSettingsError('');
    setSelectedHistoryId('');
  }, [device.id]);

  useEffect(() => {
    if (tab !== 'history' || !effectiveHistoryId || demo) return;
    if (!statistics) {
      setLiveHistory({
        loading: false,
        error: 'Live history requires a connected Home Hub.',
        rawPoints: [],
        from: Date.now() - days * 86_400_000,
        to: Date.now(),
      });
      return;
    }
    let active = true;
    const end = Date.now();
    const start = end - days * 86_400_000;
    const domain = effectiveHistoryId.split('.')[0] ?? 'sensor';
    const needsAttrs = HA_ATTRIBUTE_HISTORY_DOMAINS.has(domain);
    setLiveHistory({ loading: true, error: '', rawPoints: [], from: start, to: end });
    void statistics({
      type: 'history/history_during_period',
      entity_ids: [effectiveHistoryId],
      start_time: new Date(start).toISOString(),
      end_time: new Date(end).toISOString(),
      minimal_response: true,
      no_attributes: !needsAttrs,
      include_start_time_state: true,
      significant_changes_only: false,
    })
      .then((payload) => {
        if (!active) return;
        const raw = isRecord(payload) ? parseHistoryRows(payload[effectiveHistoryId]) : [];
        const rawPoints: HaHistorySample[] = historyPoints(raw, start, end);
        // What this device only remembers ends where it ends, and not now.
        const until = rememberedUntil(payload);
        const to = until ?? end;
        setLiveHistory({ loading: false, error: '', rawPoints, from: start, to, until });
      })
      .catch((err: unknown) => {
        if (!active) return;
        setLiveHistory({
          loading: false,
          error: err instanceof Error ? err.message : 'Failed to load history.',
          rawPoints: [],
          from: start,
          to: end,
        });
      });
    return () => {
      active = false;
    };
  }, [tab, effectiveHistoryId, days, demo, statistics]);

  const demoSamples = useMemo(
    () => (demo && tab === 'history' ? demoHistorySamples(selectedHistoryEntity, days) : []),
    [demo, tab, selectedHistoryEntity, days],
  );

  const area = snapshot.areas.find((item) => item.area_id === accessory.areaId);
  const metadata = [
    { label: 'Name', value: device.name },
    { label: 'Haus ID', value: accessory.hausId ?? '—', mono: true },
    { label: 'Entity', value: device.id, mono: true },
    { label: 'Device', value: accessory.deviceId ?? '—', mono: true },
    { label: 'Room', value: area?.name ?? 'Unassigned' },
    { label: 'Manufacturer', value: accessory.manufacturer ?? '—' },
    { label: 'Model', value: accessory.model ?? '—' },
    { label: 'State', value: device.state },
  ];

  const secondaryItems: SecondaryEntityControlItem[] = accessory.secondaryEntities.map((entity) => {
    const eid = entity.entity_id;
    const domain = eid.split('.')[0] ?? '';
    const unit =
      typeof entity.attributes.unit_of_measurement === 'string'
        ? ` ${entity.attributes.unit_of_measurement}`
        : '';
    const options = Array.isArray(entity.attributes.options)
      ? entity.attributes.options.filter((opt): opt is string => typeof opt === 'string')
      : undefined;
    const kind: SecondaryEntityControlItem['kind'] =
      (domain === 'switch' || domain === 'input_boolean') &&
      availableAction(snapshot, eid, 'toggle')
        ? 'switch'
        : (domain === 'button' || domain === 'input_button') &&
            availableAction(snapshot, eid, 'press')
          ? 'button'
          : (domain === 'select' || domain === 'input_select') &&
              options &&
              options.length > 0 &&
              availableAction(snapshot, eid, 'select', options[0])
            ? 'select'
            : 'readonly';
    return {
      id: eid,
      label: friendlyEntityLabel(entity, accessory.name),
      kind,
      valueText: kind === 'select' ? entity.state : `${entity.state}${unit}`,
      checked: entity.state === 'on',
      options,
    };
  });

  const visibilityList = allAccessories ?? [accessory];
  const hiddenHome = preferences ? preferences.hiddenHome.includes(device.id) : false;
  const hiddenApp = preferences ? preferences.hiddenApp.includes(device.id) : false;
  const canEdit = Boolean(registry && snapshot.user.is_admin && !lightGroup);
  const slowPending = useDelayedPending(
    Boolean(device.pending),
    device.pendingSince,
    DEVICE_FEEDBACK_DELAY_MS,
  );

  const controlsContent = (
    <Stack gapPx={12}>
      <Row justify="between" align="center" gapPx={8}>
        <Row gapPx={8} align="center">
          <DeviceBrandIcon device={device.deviceIcon} size={18} color={device.accent} />
          <Text tone="muted" size={12}>
            {`${area?.name ?? 'Home'} · ${device.categoryLabel ?? 'Accessory'}`}
          </Text>
        </Row>
        <Row gapPx={8} align="center">
          {slowPending && (
            <Text size={11} tone="muted">
              Updating…
            </Text>
          )}
          <KgxButton
            id={`device-${device.id}-favorite`}
            size="sm"
            variant={device.favorite ? 'filled' : 'plain'}
            disabled={!canFavorite || Boolean(lightGroup)}
            onPress={() => onFavorite(device.id, !device.favorite)}
          >
            <UiIcon name="heart" size={13} />
            <Text size={11.5}>{device.favorite ? 'Remove favorite' : 'Add to favorites'}</Text>
          </KgxButton>
        </Row>
      </Row>
      <DeviceControls
        device={device}
        snapshot={snapshot}
        preferences={preferences}
        disabled={disabled}
        onControl={onControl}
        onOpenMember={onSelectDevice}
        onSeparateLightGroup={
          onPreferencesPatch && preferences && lightGroup
            ? (groupKey) => {
                onPreferencesPatch(separateLightGroupPatch(groupKey, preferences));
                onClose();
              }
            : undefined
        }
        onPreferencesPatch={onPreferencesPatch}
        onManage={onManage}
      />
    </Stack>
  );

  const historyContent = (
    <DeviceHistoryPanel
      entities={historyEntities.map((item) => ({
        id: item.entity_id,
        label: friendlyEntityLabel(item, accessory.name),
        domain: item.entity_id.split('.')[0],
        deviceClass:
          typeof item.attributes.device_class === 'string'
            ? item.attributes.device_class
            : undefined,
        stateClass:
          typeof item.attributes.state_class === 'string' ? item.attributes.state_class : undefined,
        unit:
          typeof item.attributes.unit_of_measurement === 'string'
            ? item.attributes.unit_of_measurement
            : undefined,
        precision:
          typeof item.attributes.suggested_display_precision === 'number'
            ? item.attributes.suggested_display_precision
            : undefined,
      }))}
      selectedEntityId={effectiveHistoryId}
      days={days}
      loading={demo ? false : liveHistory.loading}
      error={demo ? '' : liveHistory.error}
      points={[]}
      rawPoints={demo ? demoSamples : liveHistory.rawPoints}
      from={demo ? undefined : liveHistory.from}
      to={demo ? undefined : liveHistory.to}
      rememberedUntil={demo ? undefined : liveHistory.until}
      onSelectEntity={setSelectedHistoryId}
      onSelectDays={setDays}
    />
  );

  const detailsContent = (
    <DeviceDetailsTab
      metadata={metadata}
      secondaryEntities={secondaryItems}
      disabled={disabled}
      onToggleSecondary={(eid) => {
        if (availableAction(snapshot, eid, 'toggle')) onControl(eid, 'toggle');
      }}
      onPressSecondary={(eid) => {
        if (availableAction(snapshot, eid, 'press')) onControl(eid, 'press');
      }}
      onSelectSecondary={(eid, option) => {
        if (availableAction(snapshot, eid, 'select', option)) onControl(eid, 'select', option);
      }}
    />
  );

  const settingsContent = (
    <Stack gapPx={10}>
      {settingsError && (
        <Text tone="critical" size={12}>
          {settingsError}
        </Text>
      )}
      <DeviceSettingsTab
        initialName={device.name}
        initialAreaId={accessory.areaId ?? ''}
        areas={snapshot.areas.map((item) => ({ id: item.area_id, name: item.name }))}
        hiddenHome={hiddenHome}
        hiddenApp={hiddenApp}
        canEdit={canEdit}
        demo={demo}
        onToggleHomeVisibility={() => {
          if (!preferences || !onPreferencesPatch) return;
          onPreferencesPatch(
            toggleHomeVisibilityPatch(accessory, visibilityList, preferences).patch,
          );
        }}
        onToggleAppVisibility={() => {
          if (!preferences || !onPreferencesPatch) return;
          onPreferencesPatch(
            toggleAppVisibilityPatch(accessory, visibilityList, preferences).patch,
          );
        }}
        onRename={(name) => {
          if (!registry) return;
          void registry.updateEntity(device.id, { name }).then(
            () => setSettingsError(''),
            (err: unknown) =>
              setSettingsError(err instanceof Error ? err.message : 'Could not rename device.'),
          );
        }}
        onMoveRoom={(nextAreaId) => {
          if (!registry) return;
          void registry.updateEntity(device.id, { area_id: nextAreaId || null }).then(
            () => setSettingsError(''),
            (err: unknown) =>
              setSettingsError(err instanceof Error ? err.message : 'Could not move device.'),
          );
        }}
      />
    </Stack>
  );

  const activeEffect = device.active ? device.lightEffect : undefined;
  const accentColor = parseCssColor(device.accent);
  const modalRim: Omit<GlassRimProps, 'preset'> | undefined = device.active
    ? activeEffect
      ? {
          opacity: 0.82,
          effectColors: [
            parseCssColor(activeEffect.palette[0]) ?? accentColor,
            parseCssColor(activeEffect.palette[1]),
            parseCssColor(activeEffect.palette[2]),
          ],
          effectMotion: activeEffect.motion,
        }
      : accentColor
        ? { opacity: 0.78, tintColor: accentColor }
        : undefined
    : undefined;

  const hasMediaRemote =
    accessory.primaryEntityId.startsWith('media_player.') &&
    Boolean(snapshot.services.remote?.send_command) &&
    accessory.secondaryEntities.some(
      (item) =>
        item.entity_id.startsWith('remote.') && !['unavailable', 'unknown'].includes(item.state),
    );
  const pinMediaRemote = hasMediaRemote && viewport.width >= 680;

  return (
    <KgxDialog
      title={device.name}
      onClose={onClose}
      size={
        hasMediaRemote
          ? 'xl'
          : accessory.powerStrip || accessory.category === 'lights'
            ? 'lg'
            : undefined
      }
      backdrop="blur"
      rim={modalRim}
      scrollable={!(pinMediaRemote && tab === 'controls')}
    >
      <DeviceDetailTabs
        activeTab={tab}
        onSelectTab={setTab}
        scrollControls={!pinMediaRemote}
        controls={controlsContent}
        history={historyContent}
        details={detailsContent}
        settings={settingsContent}
      />
    </KgxDialog>
  );
}
