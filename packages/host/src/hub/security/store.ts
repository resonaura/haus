/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import type { KeyValuePersistence } from '@haus/core/sync';
import type { HostCameraSnapshotCache } from '../../ports.js';
import type { DesktopHubSessionManager } from '../../hub-session.js';
export type HubConnectionStore = ConstructorParameters<
  typeof DesktopHubSessionManager
>[0]['store'] & {
  cameraSnapshots?: HostCameraSnapshotCache;
  loadHomeCache?: () => Promise<unknown>;
  saveHomeCache?: (value: unknown) => Promise<void>;
  syncKv?: KeyValuePersistence;
};
