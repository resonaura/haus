/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

// Includes inference and cluster polling; retain matching pre-event ring media.
export const MAX_ASSIST_DELAY_MS = 30_000;

export type MotionDetectionMode = 'objects' | 'motion';

export type ActivityTargetKind = 'person' | 'pet' | 'vehicle' | 'package' | 'object' | 'motion';

export type ActivityPerformanceProfile = 'eco' | 'balanced' | 'accurate';

export const ACTIVITY_TARGET_KINDS: readonly ActivityTargetKind[] = [
  'person',
  'pet',
  'vehicle',
  'package',
  'object',
  'motion',
];

const ALLOWED_KEYS = new Set([
  'enabled',
  'mode',
  'processor',
  'targets',
  'recognizePeople',
  'personIds',
  'recordMap',
  'performanceProfile',
  'minConfidence',
]);

const ALLOWED_TARGET_SET = new Set<string>([...ACTIVITY_TARGET_KINDS, 'animal']);
const UUID_PATTERN = /^[a-f0-9-]{36}$/;

export interface MotionDetectionSettings {
  enabled: boolean;
  mode: MotionDetectionMode;
  processor?: string;
  targets?: ActivityTargetKind[];
  recognizePeople?: boolean;
  personIds?: string[];
  recordMap?: boolean;
  performanceProfile?: ActivityPerformanceProfile;
  minConfidence?: number;
}

export function motionSettings(value: unknown): MotionDetectionSettings {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('invalid_motion_detection');
  }
  const record = value as Record<string, unknown>;
  if (
    Object.keys(record).some((key) => !ALLOWED_KEYS.has(key)) ||
    typeof record.enabled !== 'boolean' ||
    (record.processor !== undefined &&
      (typeof record.processor !== 'string' ||
        !/^[a-zA-Z0-9_.:-]{1,128}$/.test(record.processor))) ||
    (record.mode !== 'objects' && record.mode !== 'motion')
  ) {
    throw new Error('invalid_motion_detection');
  }

  let targets: ActivityTargetKind[] | undefined;
  if (record.targets !== undefined) {
    if (
      !Array.isArray(record.targets) ||
      record.targets.length === 0 ||
      record.targets.length > 8 ||
      record.targets.some((item) => typeof item !== 'string' || !ALLOWED_TARGET_SET.has(item))
    ) {
      throw new Error('invalid_motion_detection');
    }
    targets = [
      ...new Set(
        record.targets.map((item) => (item === 'animal' ? 'pet' : item) as ActivityTargetKind),
      ),
    ];
  }

  if (record.recognizePeople !== undefined && typeof record.recognizePeople !== 'boolean') {
    throw new Error('invalid_motion_detection');
  }
  if (record.recordMap !== undefined && typeof record.recordMap !== 'boolean') {
    throw new Error('invalid_motion_detection');
  }

  let personIds: string[] | undefined;
  if (record.personIds !== undefined) {
    if (
      !Array.isArray(record.personIds) ||
      record.personIds.length > 64 ||
      record.personIds.some((id) => typeof id !== 'string' || !UUID_PATTERN.test(id))
    ) {
      throw new Error('invalid_motion_detection');
    }
    personIds = [...new Set(record.personIds as string[])];
  }

  if (
    record.performanceProfile !== undefined &&
    record.performanceProfile !== 'eco' &&
    record.performanceProfile !== 'balanced' &&
    record.performanceProfile !== 'accurate'
  ) {
    throw new Error('invalid_motion_detection');
  }

  if (
    record.minConfidence !== undefined &&
    (typeof record.minConfidence !== 'number' ||
      !Number.isFinite(record.minConfidence) ||
      record.minConfidence < 0.15 ||
      record.minConfidence > 0.95)
  ) {
    throw new Error('invalid_motion_detection');
  }

  return {
    enabled: record.enabled,
    mode: record.mode,
    ...(typeof record.processor === 'string' ? { processor: record.processor } : {}),
    ...(targets ? { targets } : {}),
    ...(typeof record.recognizePeople === 'boolean'
      ? { recognizePeople: record.recognizePeople }
      : {}),
    ...(personIds ? { personIds } : {}),
    ...(typeof record.recordMap === 'boolean' ? { recordMap: record.recordMap } : {}),
    ...(record.performanceProfile ? { performanceProfile: record.performanceProfile } : {}),
    ...(typeof record.minConfidence === 'number' ? { minConfidence: record.minConfidence } : {}),
  };
}

const VALID_ASSIST_KINDS = new Set(['motion', 'person', 'pet', 'vehicle', 'package', 'object']);

export function filterAssistObservation(
  motionDetection: Partial<MotionDetectionSettings> | undefined,
  event: {
    kind: string;
    label?: string;
    confidence?: number;
    trackId?: number;
    frameIndex?: number;
    frameWidth?: number;
    frameHeight?: number;
    box?: [number, number, number, number];
    normalizedBox?: [number, number, number, number];
    personId?: string;
    personName?: string;
    personScore?: number;
    at?: number;
  },
  now: number,
) {
  if (
    !VALID_ASSIST_KINDS.has(event.kind) ||
    typeof event.at !== 'number' ||
    !Number.isFinite(event.at) ||
    Math.abs(now - event.at) > MAX_ASSIST_DELAY_MS
  ) {
    return null;
  }
  const targets = motionDetection?.targets;
  if (targets?.length && !targets.includes(event.kind as ActivityTargetKind)) return null;
  const allowedPeople = motionDetection?.personIds;
  if (
    event.kind === 'person' &&
    allowedPeople?.length &&
    (!event.personId || !allowedPeople.includes(event.personId))
  ) {
    return null;
  }
  return {
    kind: event.kind,
    label: event.label,
    confidence: event.confidence,
    trackId: event.trackId,
    frameIndex: event.frameIndex,
    frameWidth: event.frameWidth,
    frameHeight: event.frameHeight,
    box: event.box,
    normalizedBox: event.normalizedBox,
    personId: event.personId,
    personName: event.personName,
    personScore: event.personScore,
    capturedAt: event.at,
  };
}
