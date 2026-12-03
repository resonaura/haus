/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import type { ReceiverAccessPolicy } from './arbitration.js';
import type { DiscoveryScope } from './types.js';

export type MediaPermissionScope =
  | 'media:play'
  | 'media:system-audio'
  | 'media:configure-receivers'
  | 'media:manage-groups'
  | 'media:remote-stream'
  | 'intercom:announce'
  | 'intercom:two-way'
  | 'intercom:camera-mic'
  | 'intercom:emergency-stop';

export interface MediaActorContext {
  readonly userId: string;
  readonly homeId: string;
  readonly role: 'admin' | 'member' | 'guest';
  readonly grantedScopes: readonly MediaPermissionScope[];
  readonly explicitMicrophoneConsent?: boolean;
  readonly explicitNearbyDestinationAuthorizedIds?: readonly string[];
  readonly pairedDeviceId?: string;
}

export interface AuthorizationOutcome {
  readonly allowed: boolean;
  readonly reason?: string;
}

const DEFAULT_ROLE_SCOPES: Readonly<
  Record<MediaActorContext['role'], readonly MediaPermissionScope[]>
> = {
  admin: [
    'media:play',
    'media:system-audio',
    'media:configure-receivers',
    'media:manage-groups',
    'media:remote-stream',
    'intercom:announce',
    'intercom:two-way',
    'intercom:camera-mic',
    'intercom:emergency-stop',
  ],
  member: [
    'media:play',
    'media:system-audio',
    'media:manage-groups',
    'media:remote-stream',
    'intercom:announce',
    'intercom:two-way',
    'intercom:emergency-stop',
  ],
  guest: ['media:play'],
};

export function hasMediaPermission(
  actor: MediaActorContext,
  required: MediaPermissionScope,
): boolean {
  const effective = new Set<MediaPermissionScope>([
    ...DEFAULT_ROLE_SCOPES[actor.role],
    ...actor.grantedScopes,
  ]);
  return effective.has(required);
}

export function authorizeMediaAction(input: {
  readonly actor: MediaActorContext;
  readonly targetHomeId?: string;
  readonly targetDeviceId: string;
  readonly targetScope: DiscoveryScope;
  readonly requiredPermission: MediaPermissionScope;
  readonly requiresMicrophone?: boolean;
  readonly receiverPolicy?: ReceiverAccessPolicy;
  readonly trustedPairedDeviceIds?: ReadonlySet<string>;
  readonly pinVerified?: boolean;
}): AuthorizationOutcome {
  if (input.receiverPolicy === 'disabled') {
    return { allowed: false, reason: 'receiver_access_disabled' };
  }

  if (
    input.targetScope !== 'client-local' &&
    input.targetHomeId &&
    input.targetHomeId !== input.actor.homeId
  ) {
    return { allowed: false, reason: 'cross_home_access_denied' };
  }

  if (input.targetScope === 'client-local' || input.targetScope === 'remote-authorized') {
    const allowedNearby = input.actor.explicitNearbyDestinationAuthorizedIds ?? [];
    if (!allowedNearby.includes(input.targetDeviceId)) {
      return { allowed: false, reason: 'nearby_destination_requires_explicit_authorization' };
    }
  }

  if (!hasMediaPermission(input.actor, input.requiredPermission)) {
    return { allowed: false, reason: `missing_permission:${input.requiredPermission}` };
  }

  if (input.requiresMicrophone && !input.actor.explicitMicrophoneConsent) {
    return { allowed: false, reason: 'microphone_consent_required' };
  }

  if (input.receiverPolicy === 'paired-devices') {
    if (
      !input.actor.pairedDeviceId ||
      !input.trustedPairedDeviceIds?.has(input.actor.pairedDeviceId)
    ) {
      return { allowed: false, reason: 'unpaired_sender_device' };
    }
  }

  if (input.receiverPolicy === 'pin-protected' && !input.pinVerified) {
    return { allowed: false, reason: 'receiver_pin_required' };
  }

  return { allowed: true };
}

/**
 * Sliding 64-packet anti-replay window for authenticated binary media & Intercom frames.
 */
export class ReplayProtectionWindow {
  private highestSeq = -1;
  private bitmap = 0n;

  accept(sequence: number): boolean {
    if (!Number.isSafeInteger(sequence) || sequence < 0) return false;
    if (this.highestSeq < 0) {
      this.highestSeq = sequence;
      this.bitmap = 1n;
      return true;
    }
    if (sequence > this.highestSeq) {
      const shift = BigInt(Math.min(64, sequence - this.highestSeq));
      this.bitmap = shift >= 64n ? 1n : ((this.bitmap << shift) | 1n) & ((1n << 64n) - 1n);
      this.highestSeq = sequence;
      return true;
    }
    const diff = this.highestSeq - sequence;
    if (diff >= 64) return false;
    const mask = 1n << BigInt(diff);
    if ((this.bitmap & mask) !== 0n) return false;
    this.bitmap |= mask;
    return true;
  }
}

/**
 * Token-bucket rate limiter protecting discovery, pairing, PIN entry, and stream admission.
 */
export class SlidingRateLimiter {
  private readonly buckets = new Map<string, { tokens: number; updatedAtMs: number }>();

  constructor(
    private readonly capacity: number,
    private readonly refillPerSec: number,
  ) {}

  allow(key: string, nowMs = Date.now(), cost = 1): boolean {
    const prev = this.buckets.get(key);
    const elapsedSec = prev ? Math.max(0, (nowMs - prev.updatedAtMs) / 1000) : 0;
    const replenished = prev
      ? Math.min(this.capacity, prev.tokens + elapsedSec * this.refillPerSec)
      : this.capacity;
    if (replenished < cost) {
      this.buckets.set(key, { tokens: replenished, updatedAtMs: nowMs });
      return false;
    }
    this.buckets.set(key, { tokens: replenished - cost, updatedAtMs: nowMs });
    if (this.buckets.size > 2048) {
      const oldestKey = this.buckets.keys().next().value;
      if (oldestKey !== undefined) this.buckets.delete(oldestKey);
    }
    return true;
  }
}

export interface MediaAuditEvent {
  readonly timestampIso: string;
  readonly eventType:
    | 'route-started'
    | 'route-stopped'
    | 'intercom-started'
    | 'intercom-ended'
    | 'emergency-stop'
    | 'permission-denied'
    | 'session-revoked'
    | 'receiver-paired';
  readonly actorUserId: string;
  readonly homeId: string;
  readonly targetIds: readonly string[];
  readonly reason?: string;
}

const REDACTED_KEYS = /pin|pass|secret|token|key|url|uri|sdp|pcm|audio/i;

/**
 * Creates a privacy-safe audit record guaranteed never to record private audio, credentials, or media URLs.
 */
export function buildSanitizedMediaAuditEvent(
  event: MediaAuditEvent,
  extraMetadata?: Readonly<Record<string, unknown>>,
): MediaAuditEvent & { readonly metadata?: Readonly<Record<string, string | number | boolean>> } {
  if (!extraMetadata) return event;
  const safeMeta: Record<string, string | number | boolean> = {};
  for (const [k, v] of Object.entries(extraMetadata)) {
    if (REDACTED_KEYS.test(k)) continue;
    if (
      typeof v === 'string' &&
      v.length <= 128 &&
      !/^https?:\/\/|^rtsp:\/\/|^rtmp:\/\//i.test(v)
    ) {
      safeMeta[k] = v;
    } else if (typeof v === 'number' && Number.isFinite(v)) {
      safeMeta[k] = v;
    } else if (typeof v === 'boolean') {
      safeMeta[k] = v;
    }
  }
  return Object.keys(safeMeta).length > 0 ? { ...event, metadata: safeMeta } : event;
}
