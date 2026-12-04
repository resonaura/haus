/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { expect, it, vi } from 'vitest';
import { DockerAppLifecycle } from '../src/lifecycle.js';
import type { DockerPort } from '../src/docker.js';

it('preserves observed Docker-host data paths while adding a managed configuration mount', async () => {
  const oldId = '1'.repeat(64);
  const newId = '2'.repeat(64);
  const request = vi.fn(async (method: string, path: string) => {
    if (path.endsWith('/json'))
      return {
        Id: path.includes(oldId) ? oldId : newId,
        Name: '/haus-eufy-security',
        State: { Status: 'running', Running: true },
        Mounts: [{ Type: 'bind', Source: '/srv/eufy', Destination: '/data', RW: true }],
      };
    if (method === 'POST' && path.includes('/containers/create')) return { Id: newId };
    return undefined;
  });
  const lifecycle = new DockerAppLifecycle({ request } as DockerPort, {
    dataRoot: '/data/apps',
    hostDataRoot: '/srv/haus/apps',
  });
  const result = await lifecycle.update(oldId, {
    id: 'eufy-security-ws',
    name: 'Eufy',
    version: '3.1.0',
    image: 'fixture/eufy:3.1.0',
    architectures: ['amd64', 'arm64'],
    mounts: [
      { target: 'data', containerPath: '/data' },
      { target: 'data', containerPath: '/haus-config', readOnly: true },
    ],
  });
  expect(result.rolledBack).toBe(false);
  expect(request).toHaveBeenCalledWith(
    'POST',
    expect.stringContaining('/containers/create'),
    expect.objectContaining({
      HostConfig: expect.objectContaining({
        Binds: ['/srv/eufy:/data:rw', '/srv/haus/apps/eufy-security-ws/data:/haus-config:ro'],
      }),
    }),
  );
  const calls = request.mock.calls;
  expect(calls.findIndex(([, path]) => path.endsWith('/stop'))).toBeLessThan(
    calls.findIndex(([, path]) => path.endsWith('/start')),
  );
});
