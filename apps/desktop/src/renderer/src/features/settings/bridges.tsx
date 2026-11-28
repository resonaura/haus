/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { useEffect, useMemo, useState } from 'react';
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
import { BridgeSuggestionsPanel } from '@haus/ui/components';
import { encodeHomeKitQr } from '../../../../shared/qr';

export function BridgeSuggestions({ demo = false }: { readonly demo?: boolean }) {
  const [attempt, setAttempt] = useState(0);
  const [demoBridges, setDemoBridges] = useState<readonly HomeKitBridgeSummary[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [state, setState] = useState<{
    readonly status: 'loading' | 'loaded' | 'failed';
    readonly workspace: HomeKitBridgesWorkspace;
  }>(() =>
    demo
      ? { status: 'loaded', workspace: buildDemoBridgesWorkspace([]) }
      : { status: 'loading', workspace: { bridges: [], eligibleDevices: [], suggestions: [] } },
  );

  const port = useMemo<ManagementPort | undefined>(() => {
    if (demo) return undefined;
    return {
      management: async <T = unknown,>(req: Parameters<ManagementPort['management']>[0]) => {
        if (!window.hausNative?.management) {
          throw new Error('Management bridge unavailable.');
        }
        return (await window.hausNative.management(req)) as T;
      },
    };
  }, [demo]);

  useEffect(() => {
    if (demo) {
      setState({ status: 'loaded', workspace: buildDemoBridgesWorkspace(demoBridges) });
      return;
    }
    if (!port) return;
    let active = true;
    void fetchHomeKitBridgesWorkspace(port)
      .then((workspace) => {
        if (active) setState({ status: 'loaded', workspace });
      })
      .catch(() => {
        if (active) {
          setState({
            status: 'failed',
            workspace: { bridges: [], eligibleDevices: [], suggestions: [] },
          });
        }
      });
    return () => {
      active = false;
    };
  }, [attempt, demo, demoBridges, port]);

  const mutateLive = async <T,>(fn: () => Promise<T>, fallback: string): Promise<T | undefined> => {
    if (!port) return undefined;
    setBusy(true);
    setError('');
    try {
      const result = await fn();
      const workspace = await fetchHomeKitBridgesWorkspace(port);
      setState({ status: 'loaded', workspace });
      return result;
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : fallback);
      return undefined;
    } finally {
      setBusy(false);
    }
  };

  return (
    <BridgeSuggestionsPanel
      status={state.status}
      bridges={state.workspace.bridges}
      eligibleDevices={state.workspace.eligibleDevices}
      suggestions={state.workspace.suggestions}
      busy={busy}
      error={error}
      encodeQr={encodeHomeKitQr}
      onRetry={() => {
        setState((prev) => ({ ...prev, status: 'loading' }));
        setAttempt((previous) => previous + 1);
      }}
      onCreateBridge={async (input) => {
        if (demo) {
          const devices = state.workspace.eligibleDevices
            .filter((d) => input.deviceIds.includes(d.id))
            .map((d) => ({ id: d.id, name: d.name, serviceType: d.serviceType }));
          const nextIdx = demoBridges.length + 1;
          const created: HomeKitBridgeSummary = {
            id: `demo-bridge-${nextIdx}`,
            name: input.name,
            username: `02:11:22:33:44:${String(nextIdx + 10).padStart(2, '0')}`,
            pin: '031-45-154',
            setupId: 'HAUS',
            setupUri: 'X-HM://00248SP1QHAUS',
            port: 51827 + nextIdx,
            paired: false,
            controllerCount: 0,
            devices,
          };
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
        return mutateLive(
          () => createHomeKitBridge(port!, input),
          'Could not create Apple Home bridge.',
        );
      }}
      onUpdateBridge={async (bridgeId, patch) => {
        if (demo) {
          const selectedSet = patch.deviceIds ? new Set(patch.deviceIds) : undefined;
          setDemoBridges((prev) =>
            prev.map((b) => {
              if (b.id !== bridgeId) {
                return selectedSet
                  ? { ...b, devices: b.devices.filter((d) => !selectedSet.has(d.id)) }
                  : b;
              }
              const nextDevices = patch.deviceIds
                ? state.workspace.eligibleDevices
                    .filter((d) => patch.deviceIds!.includes(d.id))
                    .map((d) => ({ id: d.id, name: d.name, serviceType: d.serviceType }))
                : b.devices;
              return { ...b, name: patch.name ?? b.name, devices: nextDevices };
            }),
          );
          return undefined;
        }
        return mutateLive(
          () => updateHomeKitBridge(port!, bridgeId, patch),
          'Could not update Apple Home bridge.',
        );
      }}
      onResetBridge={async (bridgeId) => {
        if (demo) {
          setDemoBridges((prev) =>
            prev.map((b) => (b.id === bridgeId ? { ...b, paired: false, pin: '842-19-603' } : b)),
          );
          return undefined;
        }
        return mutateLive(
          () => resetHomeKitBridge(port!, bridgeId),
          'Could not reset bridge pairing.',
        );
      }}
      onDeleteBridge={async (bridgeId) => {
        if (demo) {
          setDemoBridges((prev) => prev.filter((b) => b.id !== bridgeId));
          return;
        }
        await mutateLive(
          () => deleteHomeKitBridge(port!, bridgeId),
          'Could not remove Apple Home bridge.',
        );
      }}
    />
  );
}
