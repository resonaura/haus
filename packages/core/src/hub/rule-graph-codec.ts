/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/**
 * Low-level binary wire primitives and condition codec for compact `HR\x01` automation graphs.
 */

import { isRecord } from '../record.js';

export const COMPACT_RULE_MAX_TRIGGERS = 4;
export const COMPACT_RULE_MAX_CONDITIONS = 4;
export const COMPACT_RULE_MAX_STEPS = 12;
export const COMPACT_RULE_CHUNK_BYTES = 47;

export const MODE_TO_WIRE: Record<string, number> = { single: 0, restart: 1, queued: 2 };
export const WIRE_TO_MODE = ['single', 'restart', 'queued'] as const;
const OP_TO_WIRE: Record<string, number> = {
  '==': 0,
  '!=': 1,
  '>': 2,
  '>=': 3,
  '<': 4,
  '<=': 5,
};
const WIRE_TO_OP = ['==', '!=', '>', '>=', '<', '<='] as const;

export const TRIG_STATE = 1;
export const TRIG_EVENT = 3;
export const TRIG_TIME = 4;
export const COND_STATE = 1;
export const COND_TIME = 2;
export const STEP_DEVICE_CMD = 1;
export const STEP_SCENE = 2;
export const STEP_DELAY = 3;
export const STEP_CONDITION = 4;
export const PROP_ON_OFF = 0;
export const PROP_LEVEL = 1;
export const CMD_SET_ON_OFF = 1;
export const CMD_SET_LEVEL = 2;
export const CMD_TOGGLE = 3;

export function putU16(b: Uint8Array, o: number, v: number) {
  b[o] = v & 0xff;
  b[o + 1] = (v >>> 8) & 0xff;
}

export function putU32(b: Uint8Array, o: number, v: number) {
  b[o] = v & 0xff;
  b[o + 1] = (v >>> 8) & 0xff;
  b[o + 2] = (v >>> 16) & 0xff;
  b[o + 3] = (v >>> 24) & 0xff;
}

export function getU16(b: Uint8Array, o: number): number {
  return (b[o] ?? 0) | ((b[o + 1] ?? 0) << 8);
}

export function getU32(b: Uint8Array, o: number): number {
  return (
    ((b[o] ?? 0) | ((b[o + 1] ?? 0) << 8) | ((b[o + 2] ?? 0) << 16) | ((b[o + 3] ?? 0) << 24)) >>> 0
  );
}

export function getI32(b: Uint8Array, o: number): number {
  return getU32(b, o) | 0;
}

export function numericRuleId(value: unknown): number {
  if (
    (typeof value !== 'number' && typeof value !== 'string') ||
    !/^[1-9]\d{0,9}$/.test(String(value)) ||
    Number(value) > 0xffffffff
  )
    throw new Error('numeric_hub_id_required');
  return Number(value);
}

export function parseBinaryValue(v: unknown): number {
  if (v === 'on' || v === 1 || v === true) return 1;
  if (v === 'off' || v === 0 || v === false) return 0;
  throw new Error('unsupported_automation');
}

export function parseHm(text: unknown): { hour: number; minute: number } {
  const m = typeof text === 'string' ? /^(\d{2}):(\d{2})(?::00)?$/.exec(text) : null;
  if (!m) throw new Error('unsupported_automation');
  const hour = Number(m[1]);
  const minute = Number(m[2]);
  if (hour > 23 || minute > 59) throw new Error('unsupported_automation');
  return { hour, minute };
}

export function formatHm(minTotal: number): string {
  return `${String(Math.floor(minTotal / 60)).padStart(2, '0')}:${String(minTotal % 60).padStart(2, '0')}`;
}

export function parseEventTypeId(value: unknown): number {
  if (typeof value !== 'string') throw new Error('unsupported_automation');
  return numericRuleId(value.startsWith('event:') ? value.slice(6) : value);
}

export interface EncodedCond {
  kind: number;
  negate: number;
  opOrMask: number;
  propOrAfter: number;
  epOrBefore: number;
  val: number;
}

export function encodeLeafCondition(raw: unknown, negate: boolean): EncodedCond {
  if (!isRecord(raw)) throw new Error('unsupported_automation');
  if (raw.type === 'not') {
    if (
      Object.keys(raw).some((k) => k !== 'type' && k !== 'conditions') ||
      !Array.isArray(raw.conditions) ||
      raw.conditions.length !== 1
    )
      throw new Error('unsupported_automation');
    return encodeLeafCondition(raw.conditions[0], !negate);
  }
  if (raw.type === 'state') {
    if (
      Object.keys(raw).some(
        (k) => !['type', 'endpointId', 'property', 'operator', 'value'].includes(k),
      ) ||
      typeof raw.operator !== 'string'
    )
      throw new Error('unsupported_automation');
    const op = OP_TO_WIRE[raw.operator];
    if (op === undefined) throw new Error('unsupported_automation');
    const ep = numericRuleId(raw.endpointId);
    if (raw.property === 'on_off' || raw.property === 'power' || raw.property === 'state') {
      if (op > 1) throw new Error('unsupported_automation');
      return {
        kind: COND_STATE,
        negate: negate ? 1 : 0,
        opOrMask: op,
        propOrAfter: PROP_ON_OFF,
        epOrBefore: ep,
        val: parseBinaryValue(raw.value),
      };
    }
    if (raw.property === 'brightness' || raw.property === 'level') {
      if (
        typeof raw.value !== 'number' ||
        !Number.isInteger(raw.value) ||
        raw.value < 0 ||
        raw.value > 255
      )
        throw new Error('unsupported_automation');
      return {
        kind: COND_STATE,
        negate: negate ? 1 : 0,
        opOrMask: op,
        propOrAfter: PROP_LEVEL,
        epOrBefore: ep,
        val: raw.value,
      };
    }
    throw new Error('unsupported_automation');
  }
  if (raw.type === 'time') {
    if (
      Object.keys(raw).some((k) => !['type', 'after', 'before', 'weekdays'].includes(k)) ||
      (raw.after === undefined && raw.before === undefined && raw.weekdays === undefined)
    )
      throw new Error('unsupported_automation');
    const after = raw.after !== undefined ? parseHm(raw.after) : { hour: 0, minute: 0 };
    const before = raw.before !== undefined ? parseHm(raw.before) : { hour: 0, minute: 0 };
    const afterMin = after.hour * 60 + after.minute;
    const beforeMin = before.hour * 60 + before.minute;
    if (raw.before !== undefined && beforeMin === 0) throw new Error('unsupported_automation');
    if (beforeMin !== 0 && beforeMin <= afterMin) throw new Error('unsupported_automation');
    let mask = 0;
    if (raw.weekdays !== undefined) {
      if (!Array.isArray(raw.weekdays) || raw.weekdays.length === 0)
        throw new Error('unsupported_automation');
      for (const d of raw.weekdays) {
        if (typeof d !== 'number' || !Number.isInteger(d) || d < 0 || d > 6)
          throw new Error('unsupported_automation');
        mask |= 1 << d;
      }
    }
    if (afterMin === 0 && beforeMin === 0 && mask === 0) throw new Error('unsupported_automation');
    return {
      kind: COND_TIME,
      negate: negate ? 1 : 0,
      opOrMask: mask,
      propOrAfter: afterMin,
      epOrBefore: beforeMin,
      val: 0,
    };
  }
  throw new Error('unsupported_automation');
}

export function flattenConditions(rawList: unknown): { combine: number; items: EncodedCond[] } {
  if (rawList === undefined) return { combine: 0, items: [] };
  if (!Array.isArray(rawList)) throw new Error('unsupported_automation');
  if (rawList.length === 0) return { combine: 0, items: [] };
  if (rawList.length === 1 && isRecord(rawList[0])) {
    const only = rawList[0];
    if (only.type === 'or' && Array.isArray(only.conditions) && only.conditions.length > 0) {
      if (Object.keys(only).some((k) => k !== 'type' && k !== 'conditions'))
        throw new Error('unsupported_automation');
      const flat: unknown[] = [];
      const unwrap = (arr: unknown[]) => {
        for (const x of arr) {
          if (
            isRecord(x) &&
            x.type === 'or' &&
            Array.isArray(x.conditions) &&
            Object.keys(x).every((k) => k === 'type' || k === 'conditions')
          )
            unwrap(x.conditions);
          else flat.push(x);
        }
      };
      unwrap(only.conditions);
      if (flat.length === 0 || flat.length > COMPACT_RULE_MAX_CONDITIONS)
        throw new Error('unsupported_automation');
      return { combine: 1, items: flat.map((c) => encodeLeafCondition(c, false)) };
    }
    if (only.type === 'not' && Array.isArray(only.conditions) && only.conditions.length > 1) {
      if (
        Object.keys(only).some((k) => k !== 'type' && k !== 'conditions') ||
        only.conditions.length > COMPACT_RULE_MAX_CONDITIONS
      )
        throw new Error('unsupported_automation');
      return { combine: 0, items: only.conditions.map((c) => encodeLeafCondition(c, true)) };
    }
  }
  const flat: unknown[] = [];
  const unwrap = (arr: unknown[]) => {
    for (const x of arr) {
      if (
        isRecord(x) &&
        x.type === 'and' &&
        Array.isArray(x.conditions) &&
        Object.keys(x).every((k) => k === 'type' || k === 'conditions')
      )
        unwrap(x.conditions);
      else flat.push(x);
    }
  };
  unwrap(rawList);
  if (flat.length > COMPACT_RULE_MAX_CONDITIONS) throw new Error('unsupported_automation');
  return { combine: 0, items: flat.map((c) => encodeLeafCondition(c, false)) };
}

export function decodeLeafCondition(
  kind: number,
  negate: number,
  opOrMask: number,
  propOrAfter: number,
  epOrBefore: number,
  val: number,
): Record<string, unknown> {
  let leaf: Record<string, unknown>;
  if (kind === COND_STATE) {
    const op = WIRE_TO_OP[opOrMask];
    if (!op) throw new Error('invalid_embedded_rule');
    const isOnOff = propOrAfter === PROP_ON_OFF;
    leaf = {
      type: 'state',
      endpointId: String(epOrBefore),
      property: isOnOff ? 'on_off' : 'brightness',
      operator: op,
      value: isOnOff ? (val ? 'on' : 'off') : val,
    };
  } else if (kind === COND_TIME) {
    if (propOrAfter === 0 && epOrBefore === 0 && opOrMask === 0)
      throw new Error('invalid_embedded_rule');
    leaf = { type: 'time' };
    if (propOrAfter > 0) leaf.after = formatHm(propOrAfter);
    if (epOrBefore > 0) leaf.before = formatHm(epOrBefore);
    if (opOrMask > 0) {
      const days: number[] = [];
      for (let d = 0; d < 7; ++d) if (opOrMask & (1 << d)) days.push(d);
      leaf.weekdays = days;
    }
  } else {
    throw new Error('invalid_embedded_rule');
  }
  return negate ? { type: 'not', conditions: [leaf] } : leaf;
}
