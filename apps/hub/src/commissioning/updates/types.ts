/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

export type UpdateCategory =
  'core' | 'integration' | 'plugin' | 'addon' | 'homebridge' | 'scrypted' | 'hacs' | 'firmware';

export interface UnifiedUpdateItem {
  readonly id: string;
  readonly domain: string;
  readonly title: string;
  readonly category: UpdateCategory;
  readonly installedVersion: string;
  readonly latestVersion: string;
  readonly updateAvailable: boolean;
  readonly canInstall: boolean;
  readonly inProgress?: boolean;
  readonly skippedVersion?: string;
  readonly releaseUrl?: string;
  readonly releaseSummary?: string;
  readonly checkedAt: string;
  readonly hacsRepositoryId?: string;
  readonly compatibility?: 'verified' | 'unknown' | 'incompatible';
  readonly compatibilityReason?: string;
  readonly pendingRestart?: boolean;
  readonly operationId?: string;
  readonly updatePhase?: string;
  readonly updateStatus?: 'running' | 'completed' | 'failed' | 'interrupted';
  readonly updateErrorCode?: string;
}

export interface UnifiedUpdatesResponse {
  readonly checkedAt: string;
  readonly total: number;
  readonly availableCount: number;
  readonly items: readonly UnifiedUpdateItem[];
}
