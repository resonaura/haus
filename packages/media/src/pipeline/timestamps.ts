/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/** Match FFmpeg showinfo to decoded frames without publishing its diagnostic/URL text. */
export class VideoTimestamps {
  private text = '';
  private readonly frames = new Map<number, number>();
  private ended = false;
  private waiting?: {
    index: number;
    resolve: (time: number) => void;
    reject: (error: Error) => void;
  };

  read(bytes: Buffer): void {
    this.text += bytes.toString('utf8');
    for (;;) {
      const end = this.text.indexOf('\n');
      if (end < 0) break;
      const line = this.text.slice(0, end);
      this.text = this.text.slice(end + 1);
      for (const match of line.matchAll(
        /\[(?:Parsed_)?showinfo(?:_|\s)[^\]]*\].*?\bn:\s*(\d+)\s+pts:.*?\bpts_time:\s*([-+\d.eE]+)/g,
      )) {
        const index = Number(match[1]),
          time = Number(match[2]);
        if (!Number.isSafeInteger(index) || !Number.isFinite(time)) continue;
        if (this.waiting?.index === index) {
          this.waiting.resolve(time);
          this.waiting = undefined;
        } else {
          if (this.frames.size >= 128) throw new Error('Video timing exceeded its buffer.');
          this.frames.set(index, time);
        }
      }
    }
    if (this.text.length > 8192) this.text = '';
  }

  finish(): void {
    this.ended = true;
    this.waiting?.reject(new Error('The decoder did not report video timing.'));
    this.waiting = undefined;
  }

  take(index: number, signal: AbortSignal): Promise<number> {
    signal.throwIfAborted();
    const known = this.frames.get(index);
    if (known !== undefined) {
      this.frames.delete(index);
      return Promise.resolve(known);
    }
    if (this.ended) return Promise.reject(new Error('The decoder did not report video timing.'));
    return new Promise<number>((resolve, reject) => {
      const abort = () => {
        this.waiting = undefined;
        reject(signal.reason);
      };
      signal.addEventListener('abort', abort, { once: true });
      this.waiting = {
        index,
        resolve: (time) => {
          signal.removeEventListener('abort', abort);
          resolve(time);
        },
        reject: (error) => {
          signal.removeEventListener('abort', abort);
          reject(error);
        },
      };
    });
  }
}
