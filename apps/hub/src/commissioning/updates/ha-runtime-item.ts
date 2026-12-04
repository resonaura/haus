/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import type { HaRuntimeUpdatesService } from './ha-runtime.js';
import type { UnifiedUpdateItem } from './types.js';

const phaseLabels: Record<string, string> = {
  preparing: 'preparing an isolated runtime',
  installing_core: 'installing Home Assistant Core',
  installing_dependencies: 'installing integration dependencies',
  validating: 'validating the installed runtime',
  restarting: 'restarting the integration worker',
  verifying: 'checking configured integrations',
  rolling_back: 'restoring the previous runtime',
};

export async function collectHaRuntimeUpdate(
  updates: HaRuntimeUpdatesService | undefined,
  checkedAt: string,
): Promise<UnifiedUpdateItem[]> {
  if (!updates) return [];
  try {
    const info = await updates.getUpdateInfo();
    const operation = info.operation;
    const inProgress = operation?.status === 'running';
    const releaseSummary = inProgress
      ? `Home Assistant Core is ${phaseLabels[operation.phase] ?? operation.phase}.`
      : info.updateAvailable
        ? `Home Assistant Core ${info.latestVersion} is available from ${info.releaseSource}. The update verifies configured integrations and keeps ${info.installedVersion} available for rollback.`
        : `Home Assistant Core runtime is up to date (${info.releaseSource}). Integration catalog updates are managed separately.`;
    return [
      {
        id: 'runtime:ha-core',
        domain: 'homeassistant',
        title: 'Home Assistant Core',
        category: 'core',
        installedVersion: info.installedVersion,
        latestVersion: info.latestVersion,
        updateAvailable: info.updateAvailable,
        canInstall: info.updateAvailable && !inProgress,
        inProgress,
        ...(operation
          ? {
              operationId: operation.operationId,
              updatePhase: operation.phase,
              updateStatus: operation.status,
              ...(operation.errorCode ? { updateErrorCode: operation.errorCode } : {}),
            }
          : {}),
        releaseUrl: 'https://github.com/home-assistant/core/releases',
        releaseSummary,
        checkedAt,
      },
    ];
  } catch {
    return [];
  }
}
