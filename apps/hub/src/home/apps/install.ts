/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { isDeepStrictEqual } from 'node:util';
import { validateAppManifest } from '@haus/apps';
import type {
  AppManifest,
  AppPermissionType,
  AppInstallProgressUpdate,
  DockerAppLifecycle,
} from '@haus/apps';

/** One Docker owner: fence a recognized legacy Eufy container through the existing rollback transaction. */
export async function installDockerApp(input: {
  readonly lifecycle: DockerAppLifecycle;
  readonly trustedManifest?: AppManifest;
  readonly config?: Readonly<Record<string, unknown>>;
  readonly manifest: AppManifest;
  readonly permissions: readonly AppPermissionType[];
  readonly environment: Readonly<Record<string, string>>;
  readonly progress: (update: AppInstallProgressUpdate) => void;
}) {
  const { lifecycle, manifest, permissions, environment, progress } = input;
  if (manifest.id === 'eufy-security-ws') {
    if (!isDeepStrictEqual(manifest, validateAppManifest(input.trustedManifest).manifest))
      throw Error('eufy_manifest_not_trusted');
    if (
      typeof input.config?.username !== 'string' ||
      !input.config.username.trim() ||
      typeof input.config.password !== 'string' ||
      !input.config.password
    )
      throw Error('eufy_credentials_required');
    const existing = await lifecycle.findContainer(manifest.id, undefined, manifest.image);
    if (existing.state === 'ambiguous') throw Error('eufy_container_ambiguous');
    if (existing.state !== 'missing') {
      const name = existing.observation?.name.replace(/^\//, '');
      if (name !== 'haus-eufy-security' && name !== 'haus-app-eufy-security-ws')
        throw Error('eufy_container_not_recognized');
      if (existing.state === 'stopped') await lifecycle.start(existing.containerId);
      progress({
        stage: 'starting',
        logLine: 'Taking over the existing Eufy service while preserving its connection data.',
      });
      const result = await lifecycle.update(
        existing.containerId,
        manifest,
        permissions,
        environment,
        progress,
      );
      if (result.rolledBack) throw Error(result.errorCode ?? 'eufy_migration_rolled_back');
      return { containerId: result.containerId, manifest: result.manifest, image: result.image };
    }
  }
  let created: string | undefined;
  try {
    const result = await lifecycle.install(manifest, permissions, environment, progress);
    created = result.containerId;
    progress({
      stage: 'starting',
      logLine: `Created container ${created.slice(0, 12)}; starting service…`,
    });
    try {
      await lifecycle.start(created);
    } catch {
      throw Error('app_start_failed');
    }
    return result;
  } catch (error) {
    if (created)
      await lifecycle.remove(created, true).catch(() => {
        throw Error('app_install_cleanup_failed');
      });
    throw error;
  }
}
