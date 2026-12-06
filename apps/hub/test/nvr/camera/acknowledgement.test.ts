/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { nodeJson } from '@haus/servers';
import {
  Blobs,
  CameraSessions,
  CameraContinuity,
  CameraActivity,
  createNode,
} from '../../../src/nvr/index.js';
import { engineFixture } from '../support/camera.js';
import { port } from '../support/values.js';

it('acknowledges real activity and continuity updates with JSON so the controller can retire ownership', async () => {
  const root = await mkdtemp(join(tmpdir(), 'haus-policy-ack-'));
  const key = 'fixture-key-long-enough-for-policy-acknowledgements';
  const cameras = await new CameraSessions(join(root, 'sessions'), engineFixture(), {
    max: 1,
  }).initialize();
  const continuity = await new CameraContinuity(
    join(root, 'continuity'),
    key,
    cameras,
  ).initialize();
  const activity = await new CameraActivity(join(root, 'activity'), key, cameras, {
    start: () => {
      throw Error('Unexpected detector for empty policy');
    },
    remove: () => undefined,
    jobs: new Map(),
  }).initialize();
  const blobs = new Blobs(join(root, 'blobs'));
  await blobs.initialize();
  const server = createNode({ key, blobs, cameras, continuity, cameraActivity: activity });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const node = { url: `http://127.0.0.1:${port(server)}`, allowHttp: true, key };
  try {
    for (const [path, owner] of [
      ['/v1/camera-activity', activity],
      ['/v1/camera-continuity', continuity],
    ] as const) {
      const response = await nodeJson(node, path, {
        method: 'PUT',
        data: { cameras: [] },
        timeout: 2000,
      });
      expect(response).toEqual(owner.status());
      expect(response).toMatchObject({ cameras: [] });
    }
  } finally {
    await activity.stop();
    await continuity.stop();
    await cameras.stop();
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
    await rm(root, { recursive: true, force: true });
  }
});
