/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { PassThrough } from 'node:stream';
import { uploadMediaBody } from '../media-body.js';

type Request = (path: string, init: RequestInit, timeout: number) => Promise<Response>;
type Session = { body: PassThrough; abort: AbortController; timer: ReturnType<typeof setTimeout> };

/** One authenticated microphone upload, bounded independently of a slow network. */
export class CameraTalkUpload {
  private session?: Session;
  constructor(private readonly request: Request) {}

  async start(cameraId: unknown) {
    if (typeof cameraId !== 'string' || !/^camera\.[a-z0-9_]+$/.test(cameraId))
      throw new Error('Invalid camera.');
    this.stop();
    const body = new PassThrough({ highWaterMark: 1024 });
    const abort = new AbortController();
    const session = { body, abort, timer: setTimeout(() => this.stopIf(body), 55000) };
    this.session = session;
    body.on('error', () => this.stopIf(body));
    try {
      const response = await this.request(
        `/api/cameras/${cameraId}/talk`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'audio/webm;codecs=opus' },
          body: uploadMediaBody(body),
          duplex: 'half',
          signal: abort.signal,
        } as RequestInit & { duplex: string },
        65000,
      );
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error('This camera could not start talkback. It may already be in use.');
      }
      void response.arrayBuffer().then(
        () => this.stopIf(body),
        () => this.stopIf(body),
      );
    } catch (error) {
      this.stopIf(body);
      throw error;
    }
  }

  write(input: unknown): Promise<void> {
    const session = this.session;
    if (!(input instanceof Uint8Array) || input.byteLength > 128000 || !session)
      throw new Error('The microphone session is not active.');
    if (session.body.writableLength > 16000) {
      this.stopIf(session.body);
      throw new Error('The talkback connection is too slow.');
    }
    return new Promise<void>((resolve, reject) => {
      let settled = false;
      const finish = (error?: Error | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        session.body.removeListener('close', closed);
        if (error) reject(error);
        else resolve();
      };
      const closed = () => finish(new Error('The microphone session ended.'));
      const timer = setTimeout(() => {
        finish(new Error('The talkback connection is too slow.'));
        this.stopIf(session.body);
      }, 1500);
      session.body.once('close', closed);
      session.body.write(input, finish);
    });
  }

  stop() {
    const session = this.session;
    this.session = undefined;
    if (!session) return;
    clearTimeout(session.timer);
    session.abort.abort();
    session.body.destroy();
  }

  private stopIf(body: PassThrough) {
    if (this.session?.body === body) this.stop();
  }
}
