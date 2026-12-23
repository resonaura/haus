/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { isRecord } from './record.js';

export const helperFeatureNames = [
  'cluster',
  'customTalkback',
  'eufyTalkback',
  'nvrCameraSessions',
  'previewPreheat',
  'recordingRepair',
  'sharedPreferences',
  'softwareMotion',
  'unifiedActivity',
  'verifiedOriginalPlayback',
] as const;

export type HelperFeature = (typeof helperFeatureNames)[number];
export type HelperFeatures = Partial<Record<HelperFeature, boolean>>;

export interface HelperCapabilities {
  protocol: 1 | null;
  name: string;
  version: string;
  connected: boolean;
  features: HelperFeatures;
}

const LIVE_TOPICS = [
  'home',
  'preferences',
  'cameras',
  'events',
  'heartbeat',
  'devices',
  'scenes',
  'apps',
  'pairing',
  'people',
  'media',
  'media-meters',
] as const;

/** `other` is a word that this app does not know. A hub says more than one app listens for. */
export type HelperLiveTopic = (typeof LIVE_TOPICS)[number] | 'other';

const topicId = /^[a-z][a-z-]{0,31}$/;

function liveTopic(value: unknown): HelperLiveTopic | undefined {
  if (typeof value !== 'string' || !topicId.test(value)) return undefined;
  return LIVE_TOPICS.find((topic) => topic === value) ?? 'other';
}

export interface HelperLiveMessage {
  protocol: 1;
  instance: string;
  sequence: number;
  topic: HelperLiveTopic;
  revision: string;
  connected: boolean;
  sources?: { id: string; available: boolean; expiresAt: number }[];
  stateChanges?: Record<string, Record<string, unknown>>;
  registryChanged?: boolean;
}

const instanceId = /^[a-f0-9-]{36}$/;
const revisionId = /^(0|[a-f0-9-]{36})$/;
const cameraId = /^camera\.[a-z0-9_]+$/;
const sensitiveStateKey =
  /(?:token|secret|password|auth|cookie|credential|bindkey|private|sdp|stream_url|rtsp)/i;

function isValidEndpointId(id: string): boolean {
  if (id.length === 0 || id.length > 192) return false;
  for (let i = 0; i < id.length; i += 1) {
    const code = id.charCodeAt(i);
    if (code <= 0x20 || code === 0x7f) return false;
  }
  return true;
}

function sanitizeStateValue(value: unknown, depth = 0): unknown {
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value === 'string') return value.length <= 512 ? value : undefined;
  if (depth >= 2) return undefined;
  if (Array.isArray(value)) {
    if (value.length > 64) return undefined;
    const out: unknown[] = [];
    for (const item of value) {
      const safe = sanitizeStateValue(item, depth + 1);
      if (safe === undefined) return undefined;
      out.push(safe);
    }
    return out;
  }
  if (isRecord(value)) {
    const entries = Object.entries(value);
    if (entries.length > 64) return undefined;
    const out: Record<string, unknown> = {};
    for (const [key, item] of entries) {
      if (!key || key.length > 64 || sensitiveStateKey.test(key)) continue;
      const safe = sanitizeStateValue(item, depth + 1);
      if (safe !== undefined) out[key] = safe;
    }
    return out;
  }
  return undefined;
}

function sanitizeStateChanges(raw: unknown): Record<string, Record<string, unknown>> | undefined {
  if (!isRecord(raw)) return undefined;
  const entries = Object.entries(raw);
  if (entries.length === 0 || entries.length > 64) return undefined;
  const result: Record<string, Record<string, unknown>> = {};
  for (const [endpointId, rawState] of entries) {
    if (!isValidEndpointId(endpointId) || !isRecord(rawState)) continue;
    const stateEntries = Object.entries(rawState);
    if (stateEntries.length > 64) continue;
    const clean: Record<string, unknown> = {};
    for (const [key, value] of stateEntries) {
      if (!key || key.length > 64 || sensitiveStateKey.test(key)) continue;
      const safe = sanitizeStateValue(value);
      if (safe !== undefined) clean[key] = safe;
    }
    result[endpointId] = clean;
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

/** Parse only the public, non-secret capabilities needed to negotiate Helper features. */
export function parseHelperCapabilities(value: unknown): HelperCapabilities | undefined {
  if (
    !isRecord(value) ||
    typeof value.name !== 'string' ||
    value.name.length > 64 ||
    typeof value.version !== 'string' ||
    !/^[0-9]+\.[0-9]+\.[0-9]+(?:[-+][a-zA-Z0-9.-]+)?$/.test(value.version) ||
    typeof value.connected !== 'boolean' ||
    (value.protocol !== undefined && value.protocol !== 1) ||
    !isRecord(value.features)
  )
    return undefined;

  const features: HelperFeatures = {};
  for (const feature of helperFeatureNames) {
    const supported = value.features[feature];
    if (typeof supported === 'boolean') features[feature] = supported;
  }
  return {
    protocol: value.protocol === 1 ? 1 : null,
    name: value.name,
    version: value.version,
    connected: value.connected,
    features,
  };
}

export function supportsHelperFeature(capabilities: HelperCapabilities, feature: HelperFeature) {
  return capabilities.features[feature] === true;
}

/** Validate a live frame and discard every field outside the versioned, redacted contract. */
export function parseHelperLiveMessage(
  value: unknown,
  now = Date.now(),
): HelperLiveMessage | undefined {
  const topic = isRecord(value) ? liveTopic(value.topic) : undefined;
  if (
    !topic ||
    !isRecord(value) ||
    value.protocol !== 1 ||
    typeof value.instance !== 'string' ||
    !instanceId.test(value.instance) ||
    typeof value.sequence !== 'number' ||
    !Number.isSafeInteger(value.sequence) ||
    Number(value.sequence) < 1 ||
    typeof value.connected !== 'boolean' ||
    typeof value.revision !== 'string' ||
    !revisionId.test(value.revision)
  )
    return undefined;

  const sources = value.sources;
  const safeSources =
    Array.isArray(sources) &&
    sources.length <= 256 &&
    sources.every(
      (source) =>
        isRecord(source) &&
        typeof source.id === 'string' &&
        cameraId.test(source.id) &&
        typeof source.available === 'boolean' &&
        typeof source.expiresAt === 'number' &&
        Number.isSafeInteger(source.expiresAt) &&
        Number(source.expiresAt) >= 0 &&
        Number(source.expiresAt) <= now + 120000,
    )
      ? sources.map((source) => ({
          id: String((source as { id: string }).id),
          available: Boolean((source as { available: boolean }).available),
          expiresAt: Number((source as { expiresAt: number }).expiresAt),
        }))
      : undefined;

  const safeStateChanges = sanitizeStateChanges(value.stateChanges);
  const registryChanged =
    typeof value.registryChanged === 'boolean' ? value.registryChanged : undefined;

  return {
    protocol: 1,
    instance: value.instance,
    sequence: Number(value.sequence),
    topic,
    revision: value.revision,
    connected: value.connected,
    ...(safeSources ? { sources: safeSources } : {}),
    ...(safeStateChanges ? { stateChanges: safeStateChanges } : {}),
    ...(registryChanged !== undefined ? { registryChanged } : {}),
  };
}

export type HelperDiagnosticOperation =
  | 'helper-status'
  | 'list-servers'
  | 'list-cluster'
  | 'update-storage-limit'
  | 'enroll-node'
  | 'update-node'
  | 'remove-node'
  | 'other-allowlisted';

export interface HelperDiagnostic {
  operation: HelperDiagnosticOperation;
  outcome: 'success' | 'failure';
  durationMs: number;
}

/** Public diagnostic shape deliberately excludes request paths, IDs, response bodies and errors. */
export function safeHelperDiagnostic(value: unknown): HelperDiagnostic | undefined {
  if (
    !isRecord(value) ||
    ![
      'helper-status',
      'list-servers',
      'list-cluster',
      'update-storage-limit',
      'enroll-node',
      'update-node',
      'remove-node',
      'other-allowlisted',
    ].includes(String(value.operation)) ||
    !['success', 'failure'].includes(String(value.outcome)) ||
    typeof value.durationMs !== 'number' ||
    !Number.isFinite(value.durationMs) ||
    value.durationMs < 0
  )
    return undefined;
  return {
    operation: value.operation as HelperDiagnosticOperation,
    outcome: value.outcome as HelperDiagnostic['outcome'],
    durationMs: Math.min(300000, Math.round(value.durationMs)),
  };
}
