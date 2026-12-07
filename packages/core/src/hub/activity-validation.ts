/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { isRecord } from '../record.js';

const UUID_RE = /^[a-f0-9-]{36}$/;
const EVENT_MAP_PATH = /^\/api\/events\/[a-f0-9-]{36}\/map$/;
const CAMERA_ACTIVITY_MAP_PATH = /^\/api\/cameras\/camera\.[a-z0-9_]+\/activity-map$/;
const PERSON_PATH = /^\/api\/activity\/people\/[a-f0-9-]{36}$/;
const PERSON_SAMPLES_PATH = /^\/api\/activity\/people\/[a-f0-9-]{36}\/samples$/;
const PERSON_SAMPLE_ITEM_PATH =
  /^\/api\/activity\/people\/[a-f0-9-]{36}\/samples\/[a-f0-9-]{36}$/;

const ALLOWED_TARGETS = new Set([
  'person',
  'pet',
  'animal',
  'vehicle',
  'package',
  'object',
  'motion',
]);
const ALLOWED_PROFILES = new Set(['eco', 'balanced', 'accurate']);
const ALLOWED_EMBEDDING_MODELS = new Set(['sface-v1', 'appearance-v1']);

function isNormalizedBox(value: unknown): boolean {
  return (
    Array.isArray(value) &&
    value.length === 4 &&
    value.every((n) => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 1) &&
    Number(value[2]) > Number(value[0]) &&
    Number(value[3]) > Number(value[1])
  );
}

function isValidEmbeddingSample(value: unknown): boolean {
  if (!isRecord(value)) return false;
  if (
    Object.keys(value).some(
      (key) =>
        !['model', 'embedding', 'sourceEventId', 'sourceFrameIndex', 'sourceBox'].includes(key),
    )
  ) {
    return false;
  }
  if (typeof value.model !== 'string' || !ALLOWED_EMBEDDING_MODELS.has(value.model)) return false;
  if (
    !Array.isArray(value.embedding) ||
    value.embedding.length < 32 ||
    value.embedding.length > 512 ||
    value.embedding.some((n) => typeof n !== 'number' || !Number.isFinite(n))
  ) {
    return false;
  }
  if (
    value.sourceEventId !== undefined &&
    (typeof value.sourceEventId !== 'string' || !UUID_RE.test(value.sourceEventId))
  ) {
    return false;
  }
  if (
    value.sourceFrameIndex !== undefined &&
    (typeof value.sourceFrameIndex !== 'number' ||
      !Number.isInteger(value.sourceFrameIndex) ||
      value.sourceFrameIndex < 0)
  ) {
    return false;
  }
  if (value.sourceBox !== undefined && !isNormalizedBox(value.sourceBox)) return false;
  return true;
}

/** Validates an Activity Assist `motionDetection` patch sent to a Hub or Helper. */
export function isValidMotionDetectionPatch(
  motion: unknown,
  options?: { readonly allowProcessor?: boolean },
): boolean {
  if (!isRecord(motion)) return false;
  const allowProcessor = options?.allowProcessor !== false;
  const allowedKeys = new Set([
    'enabled',
    'mode',
    'targets',
    'recognizePeople',
    'personIds',
    'recordMap',
    'performanceProfile',
    'minConfidence',
    ...(allowProcessor ? ['processor'] : []),
  ]);
  if (Object.keys(motion).some((key) => !allowedKeys.has(key))) return false;
  if (typeof motion.enabled !== 'boolean') return false;
  if (motion.mode !== 'objects' && motion.mode !== 'motion') return false;
  if (
    motion.processor !== undefined &&
    (typeof motion.processor !== 'string' || !/^[a-zA-Z0-9_.:-]{1,128}$/.test(motion.processor))
  ) {
    return false;
  }
  if (
    motion.targets !== undefined &&
    (!Array.isArray(motion.targets) ||
      motion.targets.length === 0 ||
      motion.targets.length > 8 ||
      motion.targets.some((item) => typeof item !== 'string' || !ALLOWED_TARGETS.has(item)))
  ) {
    return false;
  }
  if (motion.recognizePeople !== undefined && typeof motion.recognizePeople !== 'boolean') {
    return false;
  }
  if (
    motion.personIds !== undefined &&
    (!Array.isArray(motion.personIds) ||
      motion.personIds.length > 64 ||
      motion.personIds.some((id) => typeof id !== 'string' || !UUID_RE.test(id)))
  ) {
    return false;
  }
  if (motion.recordMap !== undefined && typeof motion.recordMap !== 'boolean') return false;
  if (
    motion.performanceProfile !== undefined &&
    (typeof motion.performanceProfile !== 'string' ||
      !ALLOWED_PROFILES.has(motion.performanceProfile))
  ) {
    return false;
  }
  if (
    motion.minConfidence !== undefined &&
    (typeof motion.minConfidence !== 'number' ||
      !Number.isFinite(motion.minConfidence) ||
      motion.minConfidence < 0.15 ||
      motion.minConfidence > 0.95)
  ) {
    return false;
  }
  return true;
}

/** True for Activity Assist paths that accept filter query strings. */
export function isActivityMapQueryPath(pathname: string): boolean {
  return CAMERA_ACTIVITY_MAP_PATH.test(pathname);
}

/** Validates Activity Intelligence JSON API operations (spatial maps, capabilities, known people). */
export function validateActivityServiceOperation(
  method: unknown,
  pathname: string,
  data: unknown,
): boolean {
  if (method === 'GET') {
    return (
      pathname === '/api/activity/capabilities' ||
      pathname === '/api/activity/people' ||
      PERSON_PATH.test(pathname) ||
      EVENT_MAP_PATH.test(pathname) ||
      CAMERA_ACTIVITY_MAP_PATH.test(pathname)
    );
  }
  if (method === 'DELETE') {
    return (
      data === undefined && (PERSON_PATH.test(pathname) || PERSON_SAMPLE_ITEM_PATH.test(pathname))
    );
  }
  if (!isRecord(data)) return false;

  if (method === 'POST' && pathname === '/api/activity/people') {
    const keys = Object.keys(data);
    if (keys.some((key) => !['name', 'notes', 'enabled', 'samples'].includes(key))) return false;
    if (typeof data.name !== 'string' || !data.name.trim() || data.name.trim().length > 80) {
      return false;
    }
    if (
      data.notes !== undefined &&
      data.notes !== null &&
      (typeof data.notes !== 'string' || data.notes.length > 400)
    ) {
      return false;
    }
    if (data.enabled !== undefined && typeof data.enabled !== 'boolean') return false;
    if (
      data.samples !== undefined &&
      (!Array.isArray(data.samples) ||
        data.samples.length > 16 ||
        data.samples.some((sample) => !isValidEmbeddingSample(sample)))
    ) {
      return false;
    }
    return true;
  }

  if (method === 'PATCH' && PERSON_PATH.test(pathname)) {
    const keys = Object.keys(data);
    if (keys.length === 0 || keys.some((key) => !['name', 'notes', 'enabled'].includes(key))) {
      return false;
    }
    if (
      data.name !== undefined &&
      (typeof data.name !== 'string' || !data.name.trim() || data.name.trim().length > 80)
    ) {
      return false;
    }
    if (
      data.notes !== undefined &&
      data.notes !== null &&
      (typeof data.notes !== 'string' || data.notes.length > 400)
    ) {
      return false;
    }
    if (data.enabled !== undefined && typeof data.enabled !== 'boolean') return false;
    return true;
  }

  if (method === 'POST' && PERSON_SAMPLES_PATH.test(pathname)) {
    if (typeof data.eventId === 'string') {
      if (!UUID_RE.test(data.eventId)) return false;
      if (
        Object.keys(data).some(
          (key) =>
            !['eventId', 'trackIndex', 'frameIndex', 'offsetMs', 'box', 'tagTrack'].includes(key),
        )
      ) {
        return false;
      }
      if (
        data.trackIndex !== undefined &&
        (typeof data.trackIndex !== 'number' ||
          !Number.isInteger(data.trackIndex) ||
          data.trackIndex < 0)
      ) {
        return false;
      }
      if (
        data.frameIndex !== undefined &&
        (typeof data.frameIndex !== 'number' ||
          !Number.isInteger(data.frameIndex) ||
          data.frameIndex < 0)
      ) {
        return false;
      }
      if (
        data.offsetMs !== undefined &&
        (typeof data.offsetMs !== 'number' || !Number.isFinite(data.offsetMs) || data.offsetMs < 0)
      ) {
        return false;
      }
      if (data.box !== undefined && !isNormalizedBox(data.box)) return false;
      if (data.tagTrack !== undefined && typeof data.tagTrack !== 'boolean') return false;
      return true;
    }
    if (typeof data.imageBase64 === 'string') {
      if (Object.keys(data).some((key) => !['imageBase64', 'box'].includes(key))) return false;
      if (!data.imageBase64.length || data.imageBase64.length > 60_000) return false;
      if (data.box !== undefined && !isNormalizedBox(data.box)) return false;
      return true;
    }
    return isValidEmbeddingSample(data);
  }

  return false;
}
