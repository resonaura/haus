/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { RemoteBinding, RemoteBindingKind, RemoteKeyRef, RemoteLayout } from './types.js';

/** An IR receiver the app can learn from (and, if `canTransmit`, send through). */
export interface RemoteDeviceInfo {
  readonly id: string;
  readonly name: string;
  readonly online: boolean;
  readonly canTransmit: boolean;
}

/** A scene or automation a key can run. */
export interface RemoteTargetOption {
  readonly kind: RemoteBindingKind;
  readonly entityId: string;
  readonly label: string;
  readonly detail?: string;
}

/** Latest code a receiver reported; `seq` changes on every press, even of the same key. */
export interface RemoteReception {
  readonly seq: number;
  readonly code: string;
}

/**
 * Everything the shared remotes UI needs from a client. Electron and GPUIX implement it once
 * each on top of their Hub session; no remote logic lives in the clients.
 */
export interface RemotesPort {
  readonly remotes: readonly RemoteLayout[];
  readonly devices: readonly RemoteDeviceInfo[];
  readonly targets: readonly RemoteTargetOption[];
  /** Latest reception per device id. */
  readonly receptions: Readonly<Record<string, RemoteReception>>;
  readonly canEdit: boolean;
  readonly onSave: (remote: RemoteLayout) => Promise<void> | void;
  readonly onDelete: (id: string) => Promise<void> | void;
  /** Runs a key the way a physical press would (IR transmit, then its scene/automation). */
  readonly onRun: (remote: RemoteLayout, ref: RemoteKeyRef) => Promise<void>;
  readonly onTransmit: (deviceId: string | undefined, code: string) => Promise<void>;
  readonly onRunBinding: (binding: RemoteBinding) => Promise<void>;
}
