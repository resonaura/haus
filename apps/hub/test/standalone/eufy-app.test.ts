/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { expect, it, vi } from 'vitest';
import {
  AppCatalog,
  DockerAppLifecycle,
  validateAppManifest,
  type AppObservation,
} from '@haus/apps';
import { installDockerApp } from '../../src/home/apps/install.js';
const id = 'a'.repeat(64),
  candidate = 'b'.repeat(64);
function setup() {
  const catalog = AppCatalog.createDefaultCatalog();
  const trusted = catalog.get('eufy-security-ws')?.manifest;
  const manifest = validateAppManifest(trusted).manifest;
  if (!manifest || !trusted) throw Error('missing_eufy_catalog');
  const lifecycle = new DockerAppLifecycle(
    {
      request: async <T>(): Promise<T> => {
        throw Error('unexpected_docker_request');
      },
    },
    { dataRoot: '/fixture/apps' },
  );
  const observation: AppObservation = {
    id,
    name: '/haus-eufy-security',
    state: 'running',
    health: 'none',
    restartCount: 0,
    image: manifest.image,
    ports: [],
  };
  const find = vi
    .spyOn(lifecycle, 'findContainer')
    .mockResolvedValue({ state: 'running', containerId: id, observation });
  const update = vi
    .spyOn(lifecycle, 'update')
    .mockResolvedValue({ containerId: candidate, rolledBack: false, manifest });
  const install = vi
    .spyOn(lifecycle, 'install')
    .mockResolvedValue({ containerId: candidate, manifest });
  const start = vi.spyOn(lifecycle, 'start').mockResolvedValue();
  const input = {
    lifecycle,
    manifest,
    trustedManifest: trusted,
    config: { username: 'fixture@example.test', password: 'fixture-password' },
    permissions: ['network:host'] as const,
    environment: {},
    progress: vi.fn(),
  };
  return { input, find, update, install, start, observation };
}
it('lists the native Eufy bridge with explicit credentials and persistent data/config mounts', () => {
  const { input } = setup();
  expect(input.manifest.image).toMatch(/^bropat\/eufy-security-ws:3\.1\.0@sha256:[a-f0-9]{64}$/);
  expect(input.manifest.secrets).toContainEqual(
    expect.objectContaining({ name: 'password', required: true }),
  );
  expect(input.manifest.mounts).toEqual([
    { target: 'data', containerPath: '/data' },
    { target: 'data', containerPath: '/haus-config', readOnly: true },
  ]);
  expect(input.manifest.cmd?.join(' ')).toContain('/haus-config/options.json');
});
it('takes over one recognized legacy owner through rollback-aware update without starting a parallel service', async () => {
  const { input, find, update, install, start } = setup();
  expect((await installDockerApp(input)).containerId).toBe(candidate);
  expect(find).toHaveBeenCalledWith(input.manifest.id, undefined, input.manifest.image);
  expect(update).toHaveBeenCalledOnce();
  expect(install).not.toHaveBeenCalled();
  expect(start).not.toHaveBeenCalled();
});
it('refuses modified manifests, ambiguous owners and unrelated containers before changing them', async () => {
  const { input, find, update, install } = setup();
  await expect(
    installDockerApp({ ...input, manifest: { ...input.manifest, cmd: ['untrusted'] } }),
  ).rejects.toThrow('eufy_manifest_not_trusted');
  expect(find).not.toHaveBeenCalled();
  find.mockResolvedValueOnce({ state: 'ambiguous', containerIds: [id, candidate] });
  await expect(installDockerApp(input)).rejects.toThrow('eufy_container_ambiguous');
  find.mockResolvedValueOnce({
    state: 'running',
    containerId: id,
    observation: { ...setup().observation, name: '/other-eufy' },
  });
  await expect(installDockerApp(input)).rejects.toThrow('eufy_container_not_recognized');
  expect(update).not.toHaveBeenCalled();
  expect(install).not.toHaveBeenCalled();
});
it('keeps rollback failure visible and validates credentials before Docker access', async () => {
  const { input, find, update, install } = setup();
  await expect(installDockerApp({ ...input, config: {} })).rejects.toThrow(
    'eufy_credentials_required',
  );
  expect(find).not.toHaveBeenCalled();
  update.mockResolvedValueOnce({
    containerId: id,
    rolledBack: true,
    errorCode: 'new_container_unhealthy',
    manifest: input.manifest,
  });
  await expect(installDockerApp(input)).rejects.toThrow('new_container_unhealthy');
  expect(install).not.toHaveBeenCalled();
});
it('creates and starts one managed container for a fresh installation', async () => {
  const { input, find, update, install, start } = setup();
  find.mockResolvedValueOnce({ state: 'missing' });
  await installDockerApp(input);
  expect(install).toHaveBeenCalledOnce();
  expect(start).toHaveBeenCalledWith(candidate);
  expect(update).not.toHaveBeenCalled();
});
