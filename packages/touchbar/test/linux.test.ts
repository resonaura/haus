/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { expect, it, vi } from 'vitest';
import { createConnection, type Socket } from 'node:net';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { linuxTouchBar } from '../src/desktop/linux.js';
import { connectTouchBar } from '../src/desktop/client.js';
import type { TouchBarSnapshot } from '../src/index.js';

it('publishes bounded local models, gates actions by revision/focus and removes its socket on close', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'haus-bar-')),
    path = join(directory, 'control.sock');
  let active = true;
  const action = vi.fn();
  const bar = linuxTouchBar(action, () => active, path);
  let socket: Socket | undefined;
  try {
    bar.update({
      revision: 7,
      title: 'Camera',
      items: [
        { id: 'live', label: 'Live', once: true },
        { id: 'play', label: 'Play', disabled: true },
      ],
    });
    await vi.waitFor(async () => expect((await stat(path)).mode & 0o777).toBe(0o600));
    socket = createConnection(path);
    socket.setEncoding('utf8');
    let data = '';
    socket.on('data', (chunk) => {
      data += chunk;
    });
    await vi.waitFor(() => expect(data).toContain('Camera'));
    socket.write(JSON.stringify({ type: 'action', id: 'live', revision: 6 }) + '\n');
    socket.write(JSON.stringify({ type: 'action', id: 'play', revision: 7 }) + '\n');
    socket.write(JSON.stringify({ type: 'action', id: 'live', revision: 7 }) + '\n');
    socket.write(JSON.stringify({ type: 'action', id: 'live', revision: 7 }) + '\n');
    await vi.waitFor(() => expect(action).toHaveBeenCalledExactlyOnceWith('live', 7));
    active = false;
    socket.write(JSON.stringify({ type: 'action', id: 'live', revision: 7 }) + '\n');
    await vi.waitFor(() => expect(data).toContain('"model":null'));
    expect(action).toHaveBeenCalledOnce();
    socket.write('x'.repeat(4097));
    await vi.waitFor(() => expect(socket?.destroyed).toBe(true));
    bar.close();
    await expect(stat(path)).rejects.toMatchObject({ code: 'ENOENT' });
  } finally {
    socket?.destroy();
    bar.close();
    await rm(directory, { recursive: true, force: true });
  }
});

it('connects the compositor client end to end, rejects stale/disabled controls and clears them on focus loss', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'haus-compositor-')),
    path = join(directory, 'control.sock');
  let active = true,
    current: TouchBarSnapshot | null = null;
  const action = vi.fn();
  const server = linuxTouchBar(action, () => active, path);
  const client = connectTouchBar(path, (next) => {
    current = next;
  });
  try {
    server.update({
      title: 'Home',
      revision: 11,
      items: [
        { id: 'home', label: 'Home' },
        { id: 'off', label: 'Off', disabled: true },
      ],
    });
    await vi.waitFor(() => expect(current?.revision).toBe(11));
    expect(client.perform('home', 10)).toBe(false);
    expect(client.perform('off', 11)).toBe(false);
    expect(client.perform('home', 11)).toBe(true);
    await vi.waitFor(() => expect(action).toHaveBeenCalledExactlyOnceWith('home', 11));
    active = false;
    await vi.waitFor(() => expect(current).toBeNull());
    expect(client.perform('home', 11)).toBe(false);
    client.close();
    active = true;
    server.update({ title: 'Home', revision: 12, items: [{ id: 'home', label: 'Home' }] });
    expect(client.perform('home', 12)).toBe(false);
    expect(action).toHaveBeenCalledOnce();
  } finally {
    client.close();
    server.close();
    await rm(directory, { recursive: true, force: true });
  }
});

it('keeps a single bridge owner even when Electron and GPUIX start together', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'haus-bar-owner-')),
    path = join(directory, 'control.sock');
  const server = linuxTouchBar(
    () => undefined,
    () => true,
    path,
  );
  try {
    expect(() =>
      linuxTouchBar(
        () => undefined,
        () => true,
        path,
      ),
    ).toThrow('Another Haus process');
  } finally {
    server.close();
    await new Promise((resolve) => setTimeout(resolve, 20));
    await rm(directory, { recursive: true, force: true });
  }
});
