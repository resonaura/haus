/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import type { SecureStore } from '../../secure-store';
import type { DesktopHubSessionManager } from '../../hub-session';
type SnapshotCache = Pick<SecureStore['cameraSnapshots'], 'get' | 'put'>;
export type HubConnectionStore = ConstructorParameters<
  typeof DesktopHubSessionManager
>[0]['store'] & {
  cameraSnapshots?: SnapshotCache;
  loadHomeCache?: () => Promise<unknown>;
  saveHomeCache?: (value: unknown) => Promise<void>;
};
