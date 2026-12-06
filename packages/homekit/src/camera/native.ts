/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import type dgram from 'node:dgram';
import type { HomeKitNativeLive, MediaSession, Start, Video } from '../contracts.js';

export function tuneHomeKitSocketBuffers(socket: dgram.Socket, sender: dgram.Socket): void {
  try {
    sender.setRecvBufferSize(1024 * 1024);
  } catch {}
  try {
    socket.setSendBufferSize(1024 * 1024);
  } catch {}
}

export function stopNativeHomeKitSession(
  nativeLive: HomeKitNativeLive | undefined,
  session: MediaSession,
  sessionId: string,
): void {
  if (!session.nativeActive) return;
  session.nativeActive = false;
  try {
    nativeLive?.stop(sessionId);
  } catch {}
}

export function canUseNativeHomeKitLive(value: Start, video: Video): boolean {
  const v = value.request.video;
  const a = value.request.audio;
  if (video.width < 1280 || v.mtu < 1220) return false;
  if (a.codec !== 'OPUS' || a.sample_rate !== 24 || a.packet_time !== 20) return false;
  if (value.microphoneMuted) return false;
  return (value.microphoneVolume ?? 100) >= 99;
}

/**
 * Attempts direct C++ SRTP/SRTCP streaming from the warm H.264 GOP + Opus relay,
 * bypassing FFmpeg startup, RTSP probing, and next-IDR GOP stalls.
 */
export async function tryStartNativeHomeKitStream(
  nativeLive: HomeKitNativeLive | undefined,
  session: MediaSession,
  value: Start,
  video: Video,
  now: () => number,
): Promise<boolean> {
  if (!nativeLive || !canUseNativeHomeKitLive(value, video)) return false;
  const videoSender = session.senders.video;
  const audioSender = session.senders.audio;
  if (!videoSender || !audioSender) return false;
  let started = false;
  try {
    started = await nativeLive.start({
      streamId: value.request.sessionID,
      context: session.context,
      video: {
        port: videoSender.address().port,
        payloadType: value.request.video.pt,
        ssrc: session.ssrc.video,
        key: session.request.video.key,
        salt: session.request.video.salt,
      },
      audio: {
        port: audioSender.address().port,
        payloadType: value.request.audio.pt,
        ssrc: session.ssrc.audio,
        key: session.request.audio.key,
        salt: session.request.audio.salt,
      },
    });
  } catch {
    started = false;
  }
  if (!started) return false;
  session.nativeActive = true;
  session.started = true;
  session.until = now() + 45000;
  return true;
}
