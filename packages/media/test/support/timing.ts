/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { MediaRuntime } from '../../src/pipeline/tools.js';

/** Numeric-only decoder diagnostics for isolated native playback fixtures. */
export class MeasuredMediaRuntime extends MediaRuntime {
  readonly decoded: { time: number; at: number }[] = [];
  readonly audio: { time: number; at: number }[] = [];
  override spawn(...args: Parameters<MediaRuntime['spawn']>) {
    const child = super.spawn(...args);
    if (args[0] !== 'ffmpeg') return child;
    let text = '';
    child.stderr?.on('data', (bytes: unknown) => {
      if (!Buffer.isBuffer(bytes)) return;
      text += bytes.toString();
      for (;;) {
        const end = text.indexOf('\n');
        if (end < 0) break;
        const line = text.slice(0, end);
        text = text.slice(end + 1);
        const match = /\[(?:Parsed_)?(a?showinfo)[^\]]*\].*?pts_time:\s*([-+\d.eE]+)/.exec(line);
        if (!match) continue;
        const data = match[1] === 'ashowinfo' ? this.audio : this.decoded;
        data.push({ time: Number(match[2]), at: performance.now() });
      }
      if (text.length > 8192) text = '';
    });
    return child;
  }
}
