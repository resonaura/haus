/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { createServer, createConnection, type Socket } from 'node:net';
import { lstatSync, chmodSync, unlinkSync } from 'node:fs';
import { touchBarSocketPath } from './path.js';
import { touchBarLease } from './lease.js';
export { touchBarSocketPath } from './path.js';
import type { TouchBarSnapshot } from '../index.js';

/** A compositor companion owns DRM/input. Haus never takes over another Touch Bar driver. */
export function linuxTouchBar(
  onAction: (id: string, revision: number) => void,
  active: () => boolean,
  path = touchBarSocketPath(),
) {
  const release = touchBarLease(path);
  let model: TouchBarSnapshot = { revision: 0, title: 'Haus', items: [] },
    client: Socket | undefined,
    timer: ReturnType<typeof setInterval> | undefined;
  let closed = false,
    last = '';
  const consumed = new Set<string>();
  const publish = () => {
    if (!client || client.destroyed) return;
    const frame = JSON.stringify({ type: 'state', model: active() ? model : null }) + '\n';
    if (frame === last) return;
    last = frame;
    if (client.writableLength > 8192) client.destroy();
    else client.write(frame);
  };
  const server = createServer((socket) => {
    if (closed || client) {
      socket.destroy();
      return;
    }
    client = socket;
    last = '';
    let buffer = '';
    socket.setEncoding('utf8');
    publish();
    timer = setInterval(publish, 250);
    timer.unref();
    socket.on('data', (data: string) => {
      buffer += data;
      if (buffer.length > 4096) {
        socket.destroy();
        return;
      }
      let end: number;
      while ((end = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        try {
          const value: unknown = JSON.parse(line);
          if (!value || typeof value !== 'object') throw new Error('Invalid action.');
          const event = value as Record<string, unknown>;
          if (
            event.type !== 'action' ||
            typeof event.id !== 'string' ||
            event.revision !== model.revision ||
            !active() ||
            !model.items.some((item) => item.id === event.id && !item.disabled)
          )
            continue;
          const item = model.items.find((item) => item.id === event.id);
          if (item?.once && consumed.has(event.id)) continue;
          if (item?.once) consumed.add(event.id);
          onAction(event.id, model.revision);
        } catch {
          socket.destroy();
          return;
        }
      }
    });
    socket.on('error', () => socket.destroy());
    socket.on('close', () => {
      if (client === socket) {
        client = undefined;
        clearInterval(timer);
        timer = undefined;
      }
    });
  });
  server.once('close', release);
  let retry = false;
  const warn = (error: Error) =>
    console.warn('Touch Bar bridge unavailable:', 'code' in error ? error.code : error.message);
  const listen = () => server.listen(path, () => chmodSync(path, 0o600));
  server.on('error', (error) => {
    if (!closed && !retry && 'code' in error && error.code === 'EADDRINUSE') {
      retry = true;
      const probe = createConnection(path);
      probe.setTimeout(500, () => probe.destroy());
      probe.on('connect', () => {
        probe.destroy();
        warn(error);
      });
      probe.on('error', (failure) => {
        probe.destroy();
        if (closed || !('code' in failure) || failure.code !== 'ECONNREFUSED') {
          warn(error);
          return;
        }
        try {
          const stat = lstatSync(path);
          if (!stat.isSocket() || stat.uid !== process.getuid?.())
            throw new Error('Touch Bar socket is not owned by this session.');
          unlinkSync(path);
          listen();
        } catch (issue) {
          warn(issue instanceof Error ? issue : error);
        }
      });
      return;
    }
    console.warn('Touch Bar bridge unavailable:', 'code' in error ? error.code : error.message);
  });
  listen();
  server.unref();
  return {
    update(next: TouchBarSnapshot) {
      if (model.revision !== next.revision) consumed.clear();
      model = next;
      publish();
    },
    detach() {
      model = { ...model, items: [] };
      publish();
    },
    close() {
      if (closed) return;
      closed = true;
      clearInterval(timer);
      client?.destroy();
      server.close();
    },
  };
}
