/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

export interface VideoOutputProfile {
  readonly width?: number;
  readonly height?: number;
  readonly fps?: number;
  readonly audio?: boolean;
  readonly discardPreroll?: boolean;
}

/** One demux/decode owner, separate bounded video/PCM pipes; absent audio never fails video. */
export function videoOutputArgs({
  width,
  height,
  fps,
  audio = false,
  discardPreroll = false,
}: VideoOutputProfile): string[] {
  const profiled = width !== undefined || height !== undefined || fps !== undefined;
  const format = profiled ? 'rawvideo' : 'image2pipe';
  const preroll = discardPreroll ? 'select=isnan(start_t)+gte(t-start_t\\,1/120),' : '';
  return [
    '-map',
    '0:v:0',
    ...(audio ? ['-map', '0:a:0?'] : ['-an']),
    '-sn',
    '-dn',
    '-vf',
    profiled
      ? `${preroll}scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:-1:-1,setsar=1,fps=${fps},showinfo=checksum=0`
      : `${preroll}vflip,showinfo=checksum=0`,
    '-pix_fmt',
    'bgra',
    '-c:v',
    profiled ? 'rawvideo' : 'bmp',
    ...(!profiled ? ['-fps_mode', 'passthrough', '-enc_time_base:v', '1:90000'] : []),
    ...(audio
      ? [
          '-c:a',
          'pcm_f32le',
          '-ac',
          '2',
          '-ar',
          '48000',
          '-af',
          'aresample=48000:async=1:first_pts=0,aformat=sample_fmts=flt:channel_layouts=stereo',
          '-f',
          'tee',
          `[select=v:f=${format}:flush_packets=1]pipe:1|[select=a:f=f32le:onfail=ignore:flush_packets=1]pipe:3`,
        ]
      : ['-f', format, '-flush_packets', '1', 'pipe:1']),
  ];
}
