/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { ChildProcess } from 'node:child_process';
import { PassThrough } from 'node:stream';
import { MediaRuntime } from '@haus/media/pipeline';
import { expect, vi } from 'vitest';
import { HostCameraStreams } from '../../src/camera/streams.js';
export const id = 'camera.fixture';
export const hub = 'http://hub.test';
export function gate() {
  let resolve!: () => void;
  const promise = new Promise<void>((ready) => {
    resolve = ready;
  });
  return { promise, resolve };
}

export class OneFrameMedia extends MediaRuntime {
  override spawn(..._args: Parameters<MediaRuntime['spawn']>): ChildProcess {
    const child = new ChildProcess();
    const output = new PassThrough();
    child.stdout = output;
    output.once('end', () => {
      Object.defineProperty(child, 'exitCode', { value: 0 });
      child.emit('close', 0);
    });
    vi.spyOn(child, 'kill').mockImplementation(() => {
      child.emit('close', null, 'SIGKILL');
      return true;
    });
    const header = Buffer.alloc(54);
    header.write('BM');
    header.writeUInt32LE(54 + 16 * 8 * 4, 2);
    header.writeUInt32LE(54, 10);
    header.writeUInt32LE(40, 14);
    header.writeInt32LE(16, 18);
    header.writeInt32LE(8, 22);
    header.writeUInt16LE(1, 26);
    header.writeUInt16LE(32, 28);
    output.end(Buffer.concat([header, Buffer.alloc(16 * 8 * 4)]));
    return child;
  }
}

export function fixture(
  warm = true,
  onWarm?: (active: boolean, owner: number, signal: AbortSignal) => Promise<void>,
  native = false,
  retentionAllowed = false,
) {
  const requests: boolean[] = [];
  let viewers = 0;
  const createViewer = vi.fn((_hub: string) => {
    const owner = ++viewers;
    return {
      request: async (input: unknown, signal: AbortSignal) => {
        expect(input).toMatchObject({ method: 'POST', path: `/api/cameras/${id}/warm` });
        if (!input || typeof input !== 'object' || !('data' in input))
          throw new Error('Missing data');
        const { data } = input;
        if (
          !data ||
          typeof data !== 'object' ||
          !('active' in data) ||
          typeof data.active !== 'boolean'
        ) {
          throw new Error('Missing activity');
        }
        requests.push(data.active);
        await onWarm?.(data.active, owner, signal);
        return {
          warm: warm && data.active,
          retentionAllowed,
          streamPath: `/api/cameras/${id}/live/index.m3u8`,
          ...(native ? { nativeStreamPath: `/api/cameras/${id}/live.ts` } : {}),
        };
      },
      media: async () => new Response(null, { status: 404 }),
      clear: vi.fn(),
    };
  });
  return {
    requests,
    createViewer,
    streams: new HostCameraStreams(
      new OneFrameMedia(),
      createViewer,
      undefined,
      native ? 'mpegts' : 'hls',
    ),
  };
}
