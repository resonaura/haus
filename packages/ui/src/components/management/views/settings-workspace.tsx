/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useEffect, useState } from 'react';
import type { AssistHelpersPort } from '@haus/core/assist';
import type { WristPort } from '@haus/core/wrist';
import { describeHubSecurity, type HubSecuritySnapshot } from '@haus/core/hub';
import type { Preferences } from '@haus/core/preferences';
import {
  buildDemoBridgesWorkspace,
  createHomeKitBridge,
  deleteHomeKitBridge,
  fetchHomeKitBridgesWorkspace,
  resetHomeKitBridge,
  updateHomeKitBridge,
  type HomeKitBridgeSummary,
  type HomeKitBridgesWorkspace,
  type ManagementPort,
} from '@haus/core/transport';
import { ICON_APPEARANCES, ICON_TINT_COLORS, ICON_VARIATIONS } from '@haus/icons';
import {
  BridgeSuggestionsPanel,
  HapticSettingsPanel,
  HelpersPanel,
  WatchPanel,
  NotesPanel,
  HomesPanel,
  PeoplePanel,
  IconStylePanel,
  LiquidGlassSettingsPanel,
  SettingsPanel,
  type DeviceHomesPort,
  type HomeKitBridgeQrSvg,
  type NotesPort,
  type SettingsDestination,
} from '../../settings/index.js';

export interface HomeSessionStatusInfo extends HubSecuritySnapshot {
  readonly hasSession: boolean;
  readonly url?: string;
  readonly kind?: 'haus-hub' | 'home-assistant';
  readonly statusText: string;
  readonly syncStatus: 'syncing' | 'synced' | 'offline';
  /** The homes of this device, where it can have more than one. */
  readonly homes?: DeviceHomesPort;
  /** The devices that help the hub, and whether this one does. */
  readonly helpers?: AssistHelpersPort;
  /** The watch of this phone. */
  readonly watch?: WristPort;
  /** Notifications of this phone. */
  readonly notes?: NotesPort;
}

function makeDemoBridge(
  name: string,
  deviceIds: readonly string[],
  workspace: HomeKitBridgesWorkspace,
  portOffset: number,
): HomeKitBridgeSummary {
  const devices = workspace.eligibleDevices
    .filter((d) => deviceIds.includes(d.id))
    .map((d) => ({ id: d.id, name: d.name, serviceType: d.serviceType }));
  const slug =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'custom';
  const hex = ((portOffset * 17 + 0x20) & 0xff).toString(16).padStart(2, '0').toUpperCase();
  return {
    id: `demo-bridge-${slug}-${portOffset}`,
    name,
    username: `02:11:22:33:44:${hex}`,
    pin: '031-45-154',
    setupId: 'HAUS',
    setupUri: 'X-HM://00248SP1QHAUS',
    port: 51827 + portOffset,
    paired: false,
    controllerCount: 0,
    devices,
  };
}

export function ConnectedSettingsView({
  demo,
  homeName,
  versionText,
  appVersion = '',
  preferences,
  disabled = false,
  canEditPreferences = true,
  sessionMeta,
  management,
  sessionKind,
  encodeQr,
  onToggleDemo,
  onConnect,
  onDisconnect,
  onTheme,
  onGrouping,
  onPreferencesPatch,
  onResetLightGroups,
  onNavigate,
}: {
  demo: boolean;
  homeName: string;
  versionText?: string;
  appVersion?: string;
  preferences: Preferences;
  disabled?: boolean;
  canEditPreferences?: boolean;
  sessionMeta?: HomeSessionStatusInfo;
  management?: ManagementPort;
  sessionKind?: 'haus-hub' | 'home-assistant';
  encodeQr?: (setupUri: string) => HomeKitBridgeQrSvg | undefined;
  onToggleDemo?: (enabled: boolean) => void;
  onConnect?: () => void;
  onDisconnect?: () => void;
  onTheme: (theme: Preferences['theme']) => void;
  onGrouping: (enabled: boolean) => void;
  onPreferencesPatch?: (patch: Partial<Preferences>) => void;
  onResetLightGroups?: () => void;
  onNavigate?: (destination: SettingsDestination) => void;
}) {
  const effectiveKind = sessionKind ?? sessionMeta?.kind;
  const shouldLoadBridges =
    demo || (!sessionMeta?.embedded && effectiveKind === 'haus-hub' && Boolean(management));
  const [bridgeAttempt, setBridgeAttempt] = useState(0);
  const [demoBridges, setDemoBridges] = useState<readonly HomeKitBridgeSummary[]>([]);
  const [bridgeBusy, setBridgeBusy] = useState(false);
  const [bridgeError, setBridgeError] = useState('');
  const [bridgeState, setBridgeState] = useState<{
    readonly status: 'loading' | 'loaded' | 'failed';
    readonly workspace: HomeKitBridgesWorkspace;
  }>(() =>
    demo
      ? { status: 'loaded', workspace: buildDemoBridgesWorkspace([]) }
      : { status: 'loading', workspace: { bridges: [], eligibleDevices: [], suggestions: [] } },
  );

  useEffect(() => {
    if (demo) {
      setBridgeState({ status: 'loaded', workspace: buildDemoBridgesWorkspace(demoBridges) });
      return;
    }
    if (!shouldLoadBridges || effectiveKind !== 'haus-hub' || !management) {
      return;
    }
    let active = true;
    setBridgeState((prev) => ({
      status: prev.status === 'loaded' ? 'loaded' : 'loading',
      workspace: prev.workspace,
    }));
    void fetchHomeKitBridgesWorkspace(management)
      .then((workspace) => {
        if (active) setBridgeState({ status: 'loaded', workspace });
      })
      .catch(() => {
        if (active) {
          setBridgeState({
            status: 'failed',
            workspace: { bridges: [], eligibleDevices: [], suggestions: [] },
          });
        }
      });
    return () => {
      active = false;
    };
  }, [
    bridgeAttempt,
    demo,
    demoBridges,
    effectiveKind,
    management,
    sessionMeta?.url,
    shouldLoadBridges,
  ]);

  const reloadLiveWorkspace = async () => {
    if (!management) return;
    const workspace = await fetchHomeKitBridgesWorkspace(management);
    setBridgeState({ status: 'loaded', workspace });
  };

  const runBridgeMutation = async <T,>(
    operation: () => Promise<T>,
    fallbackMessage: string,
  ): Promise<T | undefined> => {
    setBridgeBusy(true);
    setBridgeError('');
    try {
      const res = await operation();
      await reloadLiveWorkspace();
      return res;
    } catch (err: unknown) {
      setBridgeError(err instanceof Error ? err.message : fallbackMessage);
      return undefined;
    } finally {
      setBridgeBusy(false);
    }
  };

  const hasSession = sessionMeta?.hasSession ?? !demo;
  const statusText = demo
    ? hasSession
      ? 'Demo mode (live home paused)'
      : 'Exploring demo'
    : (sessionMeta?.statusText ?? 'Connected');
  const syncStatusText = demo
    ? 'Local demo'
    : sessionMeta?.syncStatus === 'synced'
      ? 'Saved on your hub'
      : sessionMeta?.syncStatus === 'syncing'
        ? 'Synchronizing…'
        : sessionMeta?.syncStatus === 'offline'
          ? 'Saved locally · hub sync will retry'
          : 'Local cache';
  const securityInfo =
    effectiveKind === 'haus-hub' && hasSession ? describeHubSecurity(sessionMeta) : undefined;

  return (
    <SettingsPanel
      mode={demo ? 'demo' : 'live'}
      homeName={homeName}
      statusText={statusText}
      address={sessionMeta?.url}
      versionText={versionText ?? (demo && !hasSession ? 'Demo' : 'Connected')}
      serverKindLabel={sessionMeta?.kind === 'home-assistant' ? 'Home Assistant' : 'Haus Hub'}
      hasSession={hasSession}
      theme={preferences.theme}
      autoGroupLights={preferences.autoGroupLights !== false}
      disabledLightGroupsCount={preferences.disabledLightGroups?.length ?? 0}
      favoritesCount={preferences.favorites.length}
      syncStatusText={syncStatusText}
      securityStatusText={securityInfo?.title}
      securityDetailText={securityInfo?.detail}
      appVersion={appVersion}
      busy={disabled}
      onToggleDemo={onToggleDemo}
      onConnect={onConnect}
      onDisconnect={onDisconnect}
      onTheme={onTheme}
      onGrouping={onGrouping}
      onResetLightGroups={canEditPreferences ? onResetLightGroups : undefined}
      onNavigate={onNavigate}
      iconPicker={
        onPreferencesPatch ? (
          <IconStylePanel
            appearance={preferences.iconAppearance ?? 'default'}
            variation={preferences.iconVariation ?? 'auto'}
            tintColor={preferences.iconTintColor ?? 'automatic'}
            appearances={ICON_APPEARANCES}
            variations={ICON_VARIATIONS}
            tintColors={ICON_TINT_COLORS}
            onChangeAppearance={(iconAppearance) => onPreferencesPatch({ iconAppearance })}
            onChangeVariation={(iconVariation) => onPreferencesPatch({ iconVariation })}
            onChangeTintColor={(iconTintColor) => onPreferencesPatch({ iconTintColor })}
          />
        ) : undefined
      }
      glassPanel={
        <>
          <HapticSettingsPanel />
          {onPreferencesPatch ? (
            <LiquidGlassSettingsPanel
              value={preferences.liquidGlass}
              onChange={(liquidGlass) => onPreferencesPatch({ liquidGlass })}
            />
          ) : undefined}
        </>
      }
      extra={
        <>
          {!demo && sessionMeta?.homes && <HomesPanel {...sessionMeta.homes} busy={disabled} />}
          {!demo && management && effectiveKind === 'haus-hub' && !sessionMeta?.embedded && (
            <PeoplePanel
              management={management}
              hubUrl={sessionMeta?.url}
              busy={disabled}
              encodeQr={encodeQr}
            />
          )}
          {!demo && sessionMeta?.notes && <NotesPanel port={sessionMeta.notes} />}
          {!demo && sessionMeta?.watch && <WatchPanel port={sessionMeta.watch} />}
          {!demo && sessionMeta?.helpers && <HelpersPanel port={sessionMeta.helpers} />}
          {shouldLoadBridges ? (
            <BridgeSuggestionsPanel
              status={bridgeState.status}
              bridges={bridgeState.workspace.bridges}
              eligibleDevices={bridgeState.workspace.eligibleDevices}
              suggestions={bridgeState.workspace.suggestions}
              busy={bridgeBusy}
              error={bridgeError}
              encodeQr={encodeQr}
              onRetry={() => setBridgeAttempt((previous) => previous + 1)}
              onCreateBridge={async (input) => {
                if (demo) {
                  const created = makeDemoBridge(
                    input.name,
                    input.deviceIds,
                    bridgeState.workspace,
                    demoBridges.length + 1,
                  );
                  const selectedSet = new Set(input.deviceIds);
                  setDemoBridges((prev) => [
                    ...prev.map((b) => ({
                      ...b,
                      devices: b.devices.filter((d) => !selectedSet.has(d.id)),
                    })),
                    created,
                  ]);
                  return created;
                }
                if (!management) return undefined;
                return runBridgeMutation(
                  () => createHomeKitBridge(management, input),
                  'Could not create Apple Home bridge.',
                );
              }}
              onUpdateBridge={async (bridgeId, patch) => {
                if (demo) {
                  const selectedIds = patch.deviceIds;
                  const selectedSet = selectedIds ? new Set(selectedIds) : undefined;
                  setDemoBridges((prev) =>
                    prev.map((b) => {
                      if (b.id !== bridgeId) {
                        return selectedSet
                          ? { ...b, devices: b.devices.filter((d) => !selectedSet.has(d.id)) }
                          : b;
                      }
                      const nextDevices = selectedIds
                        ? bridgeState.workspace.eligibleDevices
                            .filter((d) => selectedIds.includes(d.id))
                            .map((d) => ({ id: d.id, name: d.name, serviceType: d.serviceType }))
                        : b.devices;
                      return {
                        ...b,
                        name: patch.name ?? b.name,
                        devices: nextDevices,
                      };
                    }),
                  );
                  return undefined;
                }
                if (!management) return undefined;
                return runBridgeMutation(
                  () => updateHomeKitBridge(management, bridgeId, patch),
                  'Could not update Apple Home bridge.',
                );
              }}
              onResetBridge={async (bridgeId) => {
                if (demo) {
                  setDemoBridges((prev) =>
                    prev.map((b) =>
                      b.id === bridgeId ? { ...b, paired: false, pin: '842-19-603' } : b,
                    ),
                  );
                  return undefined;
                }
                if (!management) return undefined;
                return runBridgeMutation(
                  () => resetHomeKitBridge(management, bridgeId),
                  'Could not reset bridge pairing.',
                );
              }}
              onDeleteBridge={async (bridgeId) => {
                if (demo) {
                  setDemoBridges((prev) => prev.filter((b) => b.id !== bridgeId));
                  return;
                }
                if (!management) return;
                await runBridgeMutation(
                  () => deleteHomeKitBridge(management, bridgeId),
                  'Could not remove Apple Home bridge.',
                );
              }}
            />
          ) : undefined}
        </>
      }
    />
  );
}
