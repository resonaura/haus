/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { spawn, type ChildProcess, type StdioOptions } from 'node:child_process';
import { defaultMediaRuntime, MediaRuntime } from '../pipeline/tools.js';
import type { MediaRuntime as MediaRuntimeType } from '../pipeline/tools.js';

export interface TalkbackPipeOptions {
  targetUrl: string;
  inputFormat?: string;
  outputFormat?: string;
  sampleRate?: number;
  channels?: number;
  bitrate?: string;
  codec?: string;
  stdio?: StdioOptions;
  spawnProcess?: typeof spawn;
  runtime?: MediaRuntimeType;
}

export interface TalkbackPcmDecoderOptions {
  readonly inputFormat?: string;
  readonly sampleRate?: number;
  readonly channels?: number;
  readonly spawnProcess?: typeof spawn;
  readonly runtime?: MediaRuntimeType;
}

/**
 * Spawns ONE persistent streaming FFmpeg decoder converting incoming camera talkback audio
 * (e.g. `audio/webm` Opus from browsers/desktop/mobile) on `pipe:0` into raw interleaved
 * `pcm_f32le` frames on `pipe:1` for external Hub / Haus media graph routing.
 */
export function spawnTalkbackPcmDecoder({
  inputFormat = 'webm',
  sampleRate = 48000,
  channels = 2,
  spawnProcess,
  runtime = defaultMediaRuntime,
}: TalkbackPcmDecoderOptions = {}): ChildProcess {
  const processRuntime = spawnProcess
    ? new MediaRuntime({ tools: runtime.tools, spawnProcess })
    : runtime;
  return processRuntime.spawn(
    'ffmpeg',
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-probesize',
      '32768',
      '-analyzeduration',
      '500000',
      '-f',
      inputFormat,
      '-i',
      'pipe:0',
      '-vn',
      '-c:a',
      'pcm_f32le',
      '-ar',
      String(sampleRate),
      '-ac',
      String(channels),
      '-flush_packets',
      '1',
      '-f',
      'f32le',
      'pipe:1',
    ],
    {
      stdio: ['pipe', 'pipe', 'pipe'],
    },
  );
}

export function spawnTalkbackPipe({
  targetUrl,
  inputFormat = 'webm',
  outputFormat = 'flv',
  sampleRate = 16000,
  channels = 1,
  bitrate = '32k',
  codec = 'aac',
  stdio,
  spawnProcess,
  runtime = defaultMediaRuntime,
}: TalkbackPipeOptions): ChildProcess {
  const processRuntime = spawnProcess
    ? new MediaRuntime({ tools: runtime.tools, spawnProcess })
    : runtime;
  return processRuntime.spawn(
    'ffmpeg',
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-probesize',
      '32768',
      '-analyzeduration',
      '500000',
      '-f',
      inputFormat,
      '-i',
      'pipe:0',
      '-vn',
      '-c:a',
      codec,
      '-b:a',
      bitrate,
      '-ar',
      String(sampleRate),
      '-ac',
      String(channels),
      '-flush_packets',
      '1',
      '-f',
      outputFormat,
      targetUrl,
    ],
    {
      stdio:
        stdio ?? (targetUrl === 'pipe:1' ? ['pipe', 'pipe', 'pipe'] : ['pipe', 'ignore', 'pipe']),
    },
  );
}
