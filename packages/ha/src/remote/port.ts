/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import {
  getKey,
  type RemoteBinding,
  type RemoteDeviceInfo,
  type RemoteKey,
  type RemoteKeyRef,
  type RemoteLayout,
  type RemoteReception,
  type RemotesPort,
  type RemoteTargetOption,
} from '@haus/core/remote';
import type { HausAction, Snapshot } from '../types.js';
import {
  bindingAction,
  findIrDevices,
  irTransmitAction,
  readIrReception,
  type IrDevice,
} from './devices.js';

type RemoteSnapshot = Pick<Snapshot, 'devices' | 'entities' | 'states'>;

export function remoteDeviceInfos(snapshot: RemoteSnapshot): RemoteDeviceInfo[] {
  return findIrDevices(snapshot).map((device) => ({
    id: device.deviceId,
    name: device.name,
    online: device.online,
    canTransmit: Boolean(device.transmitterEntityId),
  }));
}

export function remoteReceptions(snapshot: RemoteSnapshot): Record<string, RemoteReception> {
  const receptions: Record<string, RemoteReception> = {};
  for (const device of findIrDevices(snapshot)) {
    const reception = readIrReception(snapshot.states, device);
    if (reception) receptions[device.deviceId] = { seq: reception.seq, code: reception.code };
  }
  return receptions;
}

/** Scenes and automations a key may run, sorted by name. */
export function remoteTargets(snapshot: Pick<Snapshot, 'states'>): RemoteTargetOption[] {
  const targets: RemoteTargetOption[] = [];
  for (const state of snapshot.states) {
    const kind = state.entity_id.startsWith('scene.')
      ? 'scene'
      : state.entity_id.startsWith('automation.')
        ? 'automation'
        : null;
    if (!kind) continue;
    const name = state.attributes.friendly_name;
    targets.push({
      kind,
      entityId: state.entity_id,
      label: typeof name === 'string' && name.trim() ? name.trim() : state.entity_id,
      detail: state.entity_id,
    });
  }
  return targets.sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true }));
}

/** The transmitter a remote should use: its pinned receiver, else the first online transmitter. */
function transmitDevice(layout: Pick<RemoteLayout, 'deviceId'>, devices: readonly IrDevice[]) {
  const scoped = layout.deviceId ? devices.filter((d) => d.deviceId === layout.deviceId) : devices;
  return scoped.find((d) => d.transmitterEntityId && d.online);
}

/**
 * Actions a key press performs: emit the learned IR code (when a transmitter exists) and run
 * the bound scene/automation. A key with only a learned signal and no transmitter does nothing
 * on screen; its binding is what matters.
 */
export function remoteKeyActions(
  layout: Pick<RemoteLayout, 'deviceId'>,
  key: Pick<RemoteKey, 'signals' | 'binding'>,
  devices: readonly IrDevice[],
): HausAction[] {
  const actions: HausAction[] = [];
  // The first learned code is the press frame; held/repeat frames are receive-only.
  const signal = key.signals?.[0];
  const device = signal ? transmitDevice(layout, devices) : undefined;
  const transmit = device && signal ? irTransmitAction(device, signal) : null;
  if (transmit) actions.push(transmit);
  if (key.binding) actions.push(bindingAction(key.binding));
  return actions;
}

export interface RemotesPortDeps {
  readonly snapshot: RemoteSnapshot;
  readonly remotes: Readonly<Record<string, RemoteLayout>> | undefined;
  readonly canEdit: boolean;
  readonly call: (action: HausAction) => Promise<unknown>;
  readonly saveRemotes: (remotes: Record<string, RemoteLayout>) => Promise<void> | void;
}

/** Builds the port both desktop clients hand to the shared `RemotesWorkspace`. */
export function buildRemotesPort(deps: RemotesPortDeps): RemotesPort {
  const { snapshot } = deps;
  const devices = findIrDevices(snapshot);
  const stored = deps.remotes ?? {};
  return {
    remotes: Object.values(stored).sort(
      (a, b) =>
        a.name.localeCompare(b.name, undefined, { numeric: true }) || a.id.localeCompare(b.id),
    ),
    devices: remoteDeviceInfos(snapshot),
    targets: remoteTargets(snapshot),
    receptions: remoteReceptions(snapshot),
    canEdit: deps.canEdit,
    onSave: (remote) => deps.saveRemotes({ ...stored, [remote.id]: remote }),
    onDelete: (id) => {
      const { [id]: _removed, ...rest } = stored;
      return deps.saveRemotes(rest);
    },
    onRun: async (remote: RemoteLayout, ref: RemoteKeyRef) => {
      const key = getKey(stored[remote.id] ?? remote, ref);
      if (!key) return;
      // Sequential on purpose: the IR frame goes out before the scene it usually accompanies.
      for (const action of remoteKeyActions(remote, key, devices)) await deps.call(action);
    },
    onTransmit: async (deviceId, code) => {
      const device = deviceId
        ? devices.find((candidate) => candidate.deviceId === deviceId)
        : transmitDevice({}, devices);
      const action = device ? irTransmitAction(device, code) : null;
      if (!action) throw new Error('No online IR transmitter.');
      await deps.call(action);
    },
    onRunBinding: async (binding: RemoteBinding) => {
      await deps.call(bindingAction(binding));
    },
  };
}
