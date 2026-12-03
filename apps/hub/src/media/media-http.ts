/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import type { ClientSession } from '@haus/core/auth';
import type { MediaActorContext } from '@haus/core/media';
import type { HubMediaService } from './media.service.js';

function isClientSession(value: unknown): value is ClientSession {
  return (
    Boolean(value) &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    typeof (value as { sessionId?: unknown }).sessionId === 'string' &&
    typeof (value as { clientId?: unknown }).clientId === 'string' &&
    typeof (value as { homeId?: unknown }).homeId === 'string' &&
    typeof (value as { clientRole?: unknown }).clientRole === 'string'
  );
}

export function actorFromMediaRequest(
  req: object | undefined,
  service: HubMediaService,
  options: { readonly explicitMicrophoneConsent?: boolean } = {},
): { readonly actor: MediaActorContext; readonly sessionId: string } {
  const session: unknown = req
    ? (Reflect.get(req, 'user') ?? Reflect.get(req, 'session'))
    : undefined;
  if (!isClientSession(session)) {
    throw new ForbiddenException({ error: 'authentication_required' });
  }

  const role: MediaActorContext['role'] =
    session.clientRole === 'admin' ? 'admin' : session.clientRole === 'member' ? 'member' : 'guest';

  const authoritativeHomeId = service.getAuthoritativeHomeId() || session.homeId;
  const userId = session.clientId.trim() || session.sessionId;
  const explicitConsent = Boolean(options.explicitMicrophoneConsent) && role !== 'guest';

  return {
    sessionId: session.sessionId,
    actor: {
      userId,
      homeId: authoritativeHomeId,
      role,
      grantedScopes: [],
      explicitMicrophoneConsent: explicitConsent,
      explicitNearbyDestinationAuthorizedIds: service.getAuthorizedNearbyIdsForUser(userId),
      pairedDeviceId: session.clientId,
    },
  };
}

export function mapMediaServiceError(err: unknown, fallbackStatus = HttpStatus.BAD_REQUEST): never {
  if (err instanceof HttpException) throw err;
  const msg = err instanceof Error ? err.message : 'media_operation_failed';
  if (
    msg.includes('unauthorized') ||
    msg.includes('not_authorized') ||
    msg.includes('missing_permission') ||
    msg.includes('denied') ||
    msg.includes('consent') ||
    msg.includes('admin') ||
    msg.includes('cross_home') ||
    msg.includes('disabled') ||
    msg.includes('unpaired_sender') ||
    msg.includes('pin_required') ||
    msg.includes('explicit_authorization')
  ) {
    throw new ForbiddenException({ error: msg });
  }
  throw new HttpException({ error: msg }, fallbackStatus);
}

export async function parseRoutePcmUpload(
  req: object,
  body?: { samplesBase64?: string; channels?: number; ptsUs?: number; eof?: boolean },
): Promise<{
  readonly interleaved: Float32Array;
  readonly channels: number;
  readonly ptsUs: number;
  readonly eof: boolean;
}> {
  const headers = (Reflect.get(req, 'headers') as Record<string, string | undefined>) ?? {};
  let channels = Number.parseInt(String(body?.channels ?? headers['x-haus-channels'] ?? '2'), 10);
  if (!Number.isInteger(channels) || channels < 1 || channels > 12) channels = 2;
  const ptsUs = Number(body?.ptsUs ?? headers['x-haus-pts-us'] ?? 0) || 0;
  const eof = Boolean(body?.eof) || headers['x-haus-eof'] === '1';

  let pcmBytes: Buffer;
  if (typeof body?.samplesBase64 === 'string') {
    pcmBytes = Buffer.from(body.samplesBase64, 'base64');
  } else if (Buffer.isBuffer(body)) {
    pcmBytes = body;
  } else {
    const raw = Reflect.get(req, 'raw') as AsyncIterable<Buffer> | undefined;
    const chunks: Buffer[] = [];
    let total = 0;
    if (raw && Symbol.asyncIterator in raw) {
      for await (const chunk of raw) {
        const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        total += b.byteLength;
        if (total > 4 * 1024 * 1024) throw new Error('pcm_payload_too_large');
        chunks.push(b);
      }
    }
    pcmBytes = Buffer.concat(chunks);
  }

  if (pcmBytes.byteLength % (channels * 4) !== 0) {
    throw new BadRequestException({ error: 'misaligned_f32le_pcm_frame' });
  }
  const sampleCount = pcmBytes.byteLength / 4;
  const interleaved = new Float32Array(sampleCount);
  for (let i = 0; i < sampleCount; i++) interleaved[i] = pcmBytes.readFloatLE(i * 4);
  return { interleaved, channels, ptsUs, eof };
}
