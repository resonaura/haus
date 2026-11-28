/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { VideoFrame } from './video.js';

const HEADER_BYTES = 54;
const MAX_PIXELS = 4096 * 2160;

/** FFmpeg's uncompressed BGRA BMP output; vflip makes its bottom-up rows GPU-ready. */
export class VideoBitmapReader {
  private readonly header = Buffer.alloc(HEADER_BYTES);
  private filled = 0;
  private pixels?: Buffer;
  private width = 0;
  private height = 0;

  *read(bytes: Buffer): Generator<VideoFrame> {
    let offset = 0;
    while (offset < bytes.length) {
      const target = this.pixels ?? this.header;
      const copied = bytes.copy(target, this.filled, offset, offset + target.length - this.filled);
      this.filled += copied;
      offset += copied;
      if (this.filled !== target.length) continue;
      this.filled = 0;
      if (!this.pixels) {
        this.width = this.header.readInt32LE(18);
        this.height = this.header.readInt32LE(22);
        const size = this.width * this.height * 4;
        if (
          this.header.toString('ascii', 0, 2) !== 'BM' ||
          this.header.readUInt32LE(10) !== HEADER_BYTES ||
          this.header.readUInt32LE(14) !== 40 ||
          this.header.readUInt16LE(26) !== 1 ||
          this.header.readUInt16LE(28) !== 32 ||
          this.header.readUInt32LE(30) !== 0 ||
          this.width < 1 ||
          this.width > 4096 ||
          this.height < 1 ||
          this.height > 4096 ||
          this.width * this.height > MAX_PIXELS ||
          this.header.readUInt32LE(2) !== HEADER_BYTES + size
        )
          throw new Error('Invalid decoded video frame.');
        this.pixels = Buffer.allocUnsafe(size);
      } else {
        const pixels = this.pixels;
        this.pixels = undefined;
        yield { width: this.width, height: this.height, pixels, format: 'bgra' };
      }
    }
  }

  finish(): void {
    if (this.pixels || this.filled) throw new Error('Truncated decoded video frame.');
  }
}
