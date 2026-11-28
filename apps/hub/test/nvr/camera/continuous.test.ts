/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { ChildProcess } from 'node:child_process';
import { PassThrough } from 'node:stream';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { expect, it, vi } from 'vitest';
import { MediaRuntime } from '@haus/media/pipeline';
import { CameraSessions, Blobs, createNode, sign } from '../../../src/nvr/index.js';
import { engineFixture, ringFixture } from '../support/camera.js';
import { input, owner } from '../support/sessions.js';
import { port } from '../support/values.js';

it('requires signed access and the active owner, reads one existing producer, and closes on revocation', async () => {
  const root = await mkdtemp(join(tmpdir(), 'haus-native-wire-'));
  const key = 'isolated-native-stream-wire-key-at-least-32-bytes';
  const outputs: ChildProcess[] = [];
  const commands: string[][] = [];
  const spawnProcess = vi.fn((...[_tool, args]: Parameters<MediaRuntime['spawn']>) => {
    commands.push([...args]);
    const child = new ChildProcess();
    const stdout = new PassThrough();
    child.stdout = stdout;
    vi.spyOn(child, 'kill').mockImplementation(() => {
      Object.defineProperty(child, 'signalCode', { value: 'SIGKILL' });
      stdout.destroy();
      child.emit('close', null, 'SIGKILL');
      return true;
    });
    stdout.write(Buffer.from([0x47, 1, 2, 3]));
    outputs.push(child);
    return child;
  });
  const engine = engineFixture({ localRtsp: (id) => `rtsp://127.0.0.1:8554/${id}`, add: vi.fn() });
  const cameras = await new CameraSessions(join(root, 'sessions'), engine, {
    runtime: new (class extends MediaRuntime {
      override spawn(...args: Parameters<MediaRuntime['spawn']>) { return spawnProcess(...args); }
    })(), ring: () => ringFixture(Date.now()),
  }).initialize();
  const blobs = new Blobs(join(root, 'blobs'));
  await blobs.initialize();
  const server = createNode({ key, blobs, cameras });
  const session = await cameras.acquire(input());
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const path = `/v1/cameras/sessions/${session.id}/live`;
  const url = `http://127.0.0.1:${port(server)}${path}`;
  const request = (leaseOwner: string) => {
    const body = JSON.stringify({ owner: leaseOwner });
    return fetch(url, { method: 'POST', body, headers: { ...sign(key, 'POST', path, createHash('sha256').update(body).digest('hex')) } });
  };
  try {
    expect((await fetch(url, { method: 'POST', body: JSON.stringify({ owner }) })).status).toBe(401);
    expect((await request('foreign-owner-123456789')).status).toBe(404);
    expect(spawnProcess).not.toHaveBeenCalled();
    const response = await request(owner);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('video/mp2t');
    if (!response.body) throw new Error('No transport stream.');
    const reader = response.body.getReader();
    expect((await reader.read()).value).toEqual(new Uint8Array([0x47, 1, 2, 3]));
    expect(engine.add).toHaveBeenCalledOnce();
    expect(spawnProcess).toHaveBeenCalledOnce();
    expect(commands[0]).toContain(`rtsp://127.0.0.1:8554/${session.id}`);
    expect(commands[0]).not.toContain(input().source.url);
    expect(commands[0]).toContain('copy');
    cameras.sessions.get(session.id)?.owners.delete(owner);
    await expect(reader.read()).rejects.toThrow();
    await delay(20);
    expect(outputs[0]?.kill).toHaveBeenCalled();
    expect(cameras.serving).toBe(0);
    reader.releaseLock();
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await cameras.stop();
    await rm(root, { recursive: true, force: true });
  }
});
