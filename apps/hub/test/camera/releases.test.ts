/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import assert from 'node:assert/strict';
import { it } from 'vitest';
import { camera, createSessionsFixture, deferred, owner, session } from './sessions-fixture.js';

it('does not acknowledge an unsuccessful NVR release or allocate another owner before confirmation', async () => {
  let failed = true,
    creates = 0;
  const releases: { owner?: unknown; node: string; path: string }[] = [];
  const f = await createSessionsFixture({
    json: async () => {
      creates++;
      return session;
    },
    request: async (node, path, options) => {
      const data = options?.data;
      releases.push({
        node: node.id,
        path,
        owner: data && typeof data === 'object' && 'owner' in data ? data.owner : undefined,
      });
      return new Response('{}', { status: failed ? 503 : 200 });
    },
  });
  try {
    assert.equal((await f.sessions.touch(camera, owner, true)).warm, true);
    await assert.rejects(f.sessions.touch(camera, owner, false), /release_unconfirmed/);
    assert.equal(f.sessions.entries.get(`${camera.id}:${owner}`)?.owner, owner);
    assert.equal((await f.sessions.touch(camera, owner + '-other', true)).warm, false);
    assert.equal(creates, 1, 'An unconfirmed release allocated another producer');
    failed = false;
    assert.equal((await f.sessions.touch(camera, owner, false)).warm, false);
    assert.equal(f.sessions.entries.size, 0);
    assert.ok(releases.every((call) => call.owner === owner && call.path.endsWith(session.id)));
    assert.equal(new Set(releases.map((call) => call.node)).size, 1);
    assert.equal((await f.sessions.touch(camera, owner + '-other', true)).warm, true);
  } finally {
    failed = false;
    await f.cleanup();
  }
});

it('waits for a pending registration and its late NVR cleanup before acknowledging release', async () => {
  const started = deferred(),
    acquired = deferred();
  const f = await createSessionsFixture({
    json: async () => {
      started.resolve();
      await acquired.promise;
      return session;
    },
  });
  const pending = f.sessions.touch(camera, owner, true);
  await started.promise;
  let released = false;
  const releasing = f.sessions.touch(camera, owner, false).then(() => {
    released = true;
  });
  try {
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(released, false, 'Release returned before the remote registration settled');
    acquired.resolve();
    await releasing;
    assert.equal((await pending).warm, false);
    assert.equal(f.sessions.entries.size, 0);
    assert.ok(f.calls.some((call) => call.method === 'DELETE' && call.path.endsWith(session.id)));
  } finally {
    acquired.resolve();
    await releasing;
    await pending;
    await f.cleanup();
  }
});

it('retains a failed late-registration cleanup even when no active entry was ever published', async () => {
  const started = deferred(),
    acquired = deferred();
  let failed = true,
    creates = 0;
  const releases: string[] = [];
  const f = await createSessionsFixture({
    json: async () => {
      creates++;
      started.resolve();
      await acquired.promise;
      return session;
    },
    request: async (_node, path) => {
      releases.push(path);
      return new Response('{}', { status: failed ? 503 : 200 });
    },
  });
  const pending = f.sessions.touch(camera, owner, true);
  await started.promise;
  const releasing = assert.rejects(f.sessions.touch(camera, owner, false), /release_unconfirmed/);
  try {
    acquired.resolve();
    await releasing;
    assert.equal((await pending).warm, false);
    assert.equal(f.sessions.entries.size, 0);
    assert.equal((await f.sessions.touch(camera, owner + '-other', true)).warm, false);
    assert.equal(creates, 1);
    failed = false;
    await f.sessions.touch(camera, owner, false);
    assert.ok(releases.every((path) => path.endsWith(session.id)));
    assert.equal((await f.sessions.touch(camera, owner + '-other', true)).warm, true);
  } finally {
    failed = false;
    acquired.resolve();
    await pending;
    await releasing;
    await f.cleanup();
  }
});

it('coalesces simultaneous releases and preserves unconfirmed owners across shutdown retries', async () => {
  let failed = true,
    deletes = 0;
  const f = await createSessionsFixture({
    request: async () => {
      deletes++;
      await new Promise<void>((resolve) => setImmediate(resolve));
      return new Response('{}', { status: failed ? 503 : 200 });
    },
  });
  try {
    await f.sessions.touch(camera, owner, true);
    await Promise.all([
      assert.rejects(f.sessions.release(camera.id, owner), /release_unconfirmed/),
      assert.rejects(f.sessions.release(camera.id, owner), /release_unconfirmed/),
    ]);
    assert.equal(deletes, 1);
    await assert.rejects(f.sessions.stop(), /release_unconfirmed/);
    assert.equal(f.sessions.entries.size, 1);
    failed = false;
    await f.sessions.stop();
    assert.equal(f.sessions.entries.size, 0);
  } finally {
    failed = false;
    await f.cleanup();
  }
});

it('retains a peer source cleanup after its viewer lease was already released', async () => {
  const sourceOwner = owner + '-source';
  let failed = true;
  const released: unknown[] = [];
  const f = await createSessionsFixture({
    request: async (_node, _path, options) => {
      const data = options?.data;
      const target = data && typeof data === 'object' && 'owner' in data ? data.owner : undefined;
      released.push(target);
      return new Response('{}', { status: failed && target === sourceOwner ? 503 : 200 });
    },
  });
  try {
    const source = await f.sessions.ensure(camera, sourceOwner);
    const receiver = f.nodes.find((node) => node.id !== source.node.id);
    assert.ok(receiver);
    await f.sessions.peerEntry(camera, owner, source, receiver);
    await assert.rejects(f.sessions.release(camera.id, owner), /release_unconfirmed/);
    assert.equal(f.sessions.entries.has(`${camera.id}:${owner}`), false);
    assert.equal(f.sessions.entries.has(`${camera.id}:${sourceOwner}`), true);
    failed = false;
    await f.sessions.release(camera.id, owner);
    assert.equal(f.sessions.entries.size, 0, 'The second close forgot the remaining source lease');
    assert.deepEqual(released, [owner, sourceOwner, sourceOwner]);
  } finally {
    failed = false;
    await f.cleanup();
  }
});
