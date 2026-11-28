/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { createConnection, type Socket } from 'node:net';
import { parseTouchBarModel, type TouchBarSnapshot } from '../index.js';

/** Bounded compositor client; no action is queued across focus loss or reconnect. */
export function connectTouchBar(path: string, onModel: (model: TouchBarSnapshot | null) => void) {
  let disposed = false,
    timer: ReturnType<typeof setTimeout> | undefined,
    socket: Socket | undefined,
    model: TouchBarSnapshot | null = null;
  const publish = (next: TouchBarSnapshot | null) => {
    model = next;
    onModel(next);
  };
  const connect = () => {
    if (disposed) return;
    const connection = createConnection(path);
    socket = connection;
    connection.setEncoding('utf8');
    let buffer = '';
    connection.on('data', (chunk: string) => {
      buffer += chunk;
      if (buffer.length > 16384) {
        connection.destroy();
        return;
      }
      let end: number;
      while ((end = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        try {
          const value: unknown = JSON.parse(line);
          if (
            !value ||
            typeof value !== 'object' ||
            !('type' in value) ||
            value.type !== 'state' ||
            !('model' in value)
          )
            throw new Error('Invalid Touch Bar frame.');
          if (value.model === null) {
            publish(null);
            continue;
          }
          const parsed = parseTouchBarModel(value.model);
          if (
            !value.model ||
            typeof value.model !== 'object' ||
            !('revision' in value.model) ||
            typeof value.model.revision !== 'number' ||
            !Number.isSafeInteger(value.model.revision) ||
            value.model.revision < 0
          )
            throw new Error('Invalid Touch Bar revision.');
          publish({ ...parsed, revision: value.model.revision });
        } catch {
          connection.destroy();
          return;
        }
      }
    });
    connection.on('error', () => connection.destroy());
    connection.on('close', () => {
      if (socket === connection) socket = undefined;
      if (!disposed) {
        publish(null);
        timer = setTimeout(connect, 2000);
        timer.unref();
      }
    });
  };
  connect();
  return {
    perform(id: string, revision: number) {
      if (
        disposed ||
        !socket ||
        socket.destroyed ||
        socket.writableLength >= 4096 ||
        model?.revision !== revision ||
        !model.items.some((item) => item.id === id && !item.disabled)
      )
        return false;
      socket.write(JSON.stringify({ type: 'action', id, revision }) + '\n');
      return true;
    },
    close() {
      if (disposed) return;
      disposed = true;
      clearTimeout(timer);
      socket?.destroy();
      socket = undefined;
      model = null;
    },
  };
}
