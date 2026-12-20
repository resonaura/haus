/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/**
 * Canonical v1 binary automation graph codec (`HR\x01`) for compact embedded Hubs.
 * Byte-for-byte identical to `packages/native/include/haus/runtime/codec.hpp` and
 * validated against `haus/api/graph.hpp` so neither side silently alters semantics.
 */

import { isRecord } from '../record.js';
import {
  CMD_SET_LEVEL,
  CMD_SET_ON_OFF,
  CMD_TOGGLE,
  COMPACT_RULE_CHUNK_BYTES,
  COMPACT_RULE_MAX_CONDITIONS,
  COMPACT_RULE_MAX_STEPS,
  COMPACT_RULE_MAX_TRIGGERS,
  COND_STATE,
  decodeLeafCondition,
  encodeLeafCondition,
  flattenConditions,
  formatHm,
  getI32,
  getU16,
  getU32,
  MODE_TO_WIRE,
  numericRuleId,
  parseBinaryValue,
  parseEventTypeId,
  parseHm,
  PROP_ON_OFF,
  putU16,
  putU32,
  STEP_CONDITION,
  STEP_DELAY,
  STEP_DEVICE_CMD,
  STEP_SCENE,
  TRIG_EVENT,
  TRIG_STATE,
  TRIG_TIME,
  WIRE_TO_MODE,
} from './rule-graph-codec.js';

export {
  COMPACT_RULE_CHUNK_BYTES,
  COMPACT_RULE_MAX_CONDITIONS,
  COMPACT_RULE_MAX_STEPS,
  COMPACT_RULE_MAX_TRIGGERS,
};

function writeTrigger(buf: Uint8Array, pos: number, t: unknown) {
  if (!isRecord(t)) throw new Error('unsupported_automation');
  if (t.type === 'state') {
    if (
      Object.keys(t).some((k) => !['type', 'endpointId', 'property', 'from', 'to'].includes(k)) ||
      !(
        t.property === undefined ||
        t.property === 'state' ||
        t.property === 'on_off' ||
        t.property === 'power'
      )
    )
      throw new Error('unsupported_automation');
    const hasFrom = t.from !== undefined;
    const hasTo = t.to !== undefined;
    buf[pos] = TRIG_STATE;
    buf[pos + 1] = (hasFrom ? 1 : 0) | (hasTo ? 2 : 0);
    putU16(buf, pos + 2, PROP_ON_OFF);
    putU32(buf, pos + 4, numericRuleId(t.endpointId));
    putU32(buf, pos + 8, hasFrom ? parseBinaryValue(t.from) : 0);
    putU32(buf, pos + 12, hasTo ? parseBinaryValue(t.to) : 0);
  } else if (t.type === 'time') {
    if (Object.keys(t).some((k) => k !== 'type' && k !== 'at'))
      throw new Error('unsupported_automation');
    const hm = parseHm(t.at);
    buf[pos] = TRIG_TIME;
    buf[pos + 1] = hm.hour;
    buf[pos + 2] = hm.minute;
    buf[pos + 3] = 127;
  } else if (t.type === 'event') {
    if (Object.keys(t).some((k) => k !== 'type' && k !== 'eventType' && k !== 'endpointId'))
      throw new Error('unsupported_automation');
    buf[pos] = TRIG_EVENT;
    putU32(buf, pos + 4, parseEventTypeId(t.eventType));
    putU32(buf, pos + 8, t.endpointId !== undefined ? numericRuleId(t.endpointId) : 0);
  } else {
    throw new Error('unsupported_automation');
  }
}

function writeFinalAction(buf: Uint8Array, pos: number, step: Record<string, unknown>) {
  if (
    step.type !== 'action' ||
    Object.keys(step).some((k) => k !== 'type' && k !== 'action') ||
    !isRecord(step.action) ||
    Object.keys(step.action).some((k) => k !== 'kind' && k !== 'payload') ||
    !isRecord(step.action.payload)
  )
    throw new Error('unsupported_automation');
  const { kind, payload } = step.action;
  if (kind === 'activate_scene') {
    if (Object.keys(payload).some((k) => k !== 'sceneId'))
      throw new Error('unsupported_automation_action');
    buf[pos] = STEP_SCENE;
    putU32(buf, pos + 4, numericRuleId(payload.sceneId));
    return;
  }
  if (
    kind !== 'device_command' ||
    Object.keys(payload).some(
      (k) => !['endpointId', 'command', 'capability', 'parameters'].includes(k),
    )
  )
    throw new Error('unsupported_automation_action');
  const ep = numericRuleId(payload.endpointId);
  const params = payload.parameters;
  if (params !== undefined && !isRecord(params)) throw new Error('unsupported_automation_action');
  const paramKeys = isRecord(params) ? Object.keys(params) : [];
  if (payload.command === 'toggle') {
    if (
      (payload.capability !== undefined && payload.capability !== 'on_off') ||
      paramKeys.length > 0
    )
      throw new Error('unsupported_automation_action');
    buf[pos] = STEP_DEVICE_CMD;
    putU16(buf, pos + 2, CMD_TOGGLE);
    putU32(buf, pos + 4, ep);
  } else if (
    (payload.command === 'turn_on' && paramKeys.length === 1 && paramKeys[0] === 'brightness') ||
    payload.command === 'set_brightness' ||
    payload.command === 'set_level' ||
    payload.command === 'setLevel'
  ) {
    const validParamKey =
      paramKeys.length === 1 &&
      (paramKeys[0] === 'brightness' || paramKeys[0] === 'level' || paramKeys[0] === 'value');
    const bri = validParamKey && isRecord(params) ? params[paramKeys[0]!] : undefined;
    if (
      !validParamKey ||
      (payload.capability !== undefined &&
        payload.capability !== 'on_off' &&
        payload.capability !== 'brightness') ||
      typeof bri !== 'number' ||
      !Number.isInteger(bri) ||
      bri < 0 ||
      bri > 255
    )
      throw new Error('unsupported_automation_action');
    buf[pos] = STEP_DEVICE_CMD;
    buf[pos + 1] = 1;
    putU16(buf, pos + 2, CMD_SET_LEVEL);
    putU32(buf, pos + 4, ep);
    putU32(buf, pos + 8, bri);
  } else if (payload.command === 'turn_on' || payload.command === 'turn_off') {
    if (
      (payload.capability !== undefined && payload.capability !== 'on_off') ||
      paramKeys.length > 0
    )
      throw new Error('unsupported_automation_action');
    buf[pos] = STEP_DEVICE_CMD;
    buf[pos + 1] = 1;
    putU16(buf, pos + 2, CMD_SET_ON_OFF);
    putU32(buf, pos + 4, ep);
    putU32(buf, pos + 8, payload.command === 'turn_on' ? 1 : 0);
  } else {
    throw new Error('unsupported_automation_action');
  }
}

export function encodeCompactRuleGraph(
  id: number | string,
  rule: Record<string, unknown>,
): Record<string, unknown> {
  const { triggers, conditions, actions, enabled, mode } = rule;
  if (
    typeof enabled !== 'boolean' ||
    (typeof id === 'number' && (id & 0x40000000) !== 0) ||
    rule.readOnly === true ||
    (isRecord(rule.metadata) && rule.metadata.migration) ||
    !Array.isArray(triggers) ||
    triggers.length === 0 ||
    triggers.length > COMPACT_RULE_MAX_TRIGGERS ||
    !Array.isArray(actions) ||
    actions.length === 0 ||
    actions.length > COMPACT_RULE_MAX_STEPS
  )
    throw new Error('unsupported_automation');
  const modeWire =
    MODE_TO_WIRE[mode === undefined ? 'single' : typeof mode === 'string' ? mode : ''];
  if (modeWire === undefined) throw new Error('unsupported_automation');

  const condBlock = flattenConditions(conditions);
  const buf = new Uint8Array(
    12 + triggers.length * 16 + condBlock.items.length * 14 + actions.length * 14,
  );
  buf[0] = 0x48;
  buf[1] = 0x52;
  buf[2] = 1;
  buf[3] = enabled ? 1 : 0;
  putU32(buf, 4, 1);
  buf[8] = (modeWire & 0x0f) | ((condBlock.combine & 0x01) << 4);
  buf[10] = (triggers.length & 0x0f) | ((condBlock.items.length & 0x0f) << 4);
  buf[11] = actions.length;

  let pos = 12;
  for (const t of triggers) {
    writeTrigger(buf, pos, t);
    pos += 16;
  }
  for (const c of condBlock.items) {
    buf[pos] = c.kind;
    buf[pos + 1] = c.negate;
    buf[pos + 2] = c.opOrMask;
    putU16(buf, pos + 4, c.propOrAfter);
    if (c.kind === COND_STATE) {
      putU32(buf, pos + 6, c.epOrBefore);
      putU32(buf, pos + 10, c.val);
    } else putU16(buf, pos + 6, c.epOrBefore);
    pos += 14;
  }
  for (let i = 0; i < actions.length; ++i, pos += 14) {
    const step = actions[i];
    if (!isRecord(step)) throw new Error('unsupported_automation');
    if (i === actions.length - 1) {
      writeFinalAction(buf, pos, step);
    } else if (step.type === 'delay') {
      if (
        Object.keys(step).some((k) => k !== 'type' && k !== 'durationMs') ||
        typeof step.durationMs !== 'number' ||
        !Number.isInteger(step.durationMs) ||
        step.durationMs <= 0 ||
        step.durationMs > 0x7fffffff
      )
        throw new Error('unsupported_automation');
      buf[pos] = STEP_DELAY;
      putU32(buf, pos + 4, step.durationMs);
    } else if (step.type === 'condition') {
      if (Object.keys(step).some((k) => k !== 'type' && k !== 'condition'))
        throw new Error('unsupported_automation');
      const c = encodeLeafCondition(step.condition, false);
      buf[pos] = STEP_CONDITION;
      buf[pos + 1] = c.kind;
      buf[pos + 2] = c.negate;
      buf[pos + 3] = c.opOrMask;
      putU16(buf, pos + 4, c.propOrAfter);
      if (c.kind === COND_STATE) {
        putU32(buf, pos + 6, c.epOrBefore);
        putU32(buf, pos + 10, c.val);
      } else putU16(buf, pos + 6, c.epOrBefore);
    } else {
      throw new Error('unsupported_automation');
    }
  }

  const out: Record<string, unknown> = {
    id,
    enabled,
    ...(typeof rule.name === 'string' && rule.name.length > 0 ? { name: rule.name } : {}),
  };
  for (let off = 0, idx = 0; off < buf.length; off += COMPACT_RULE_CHUNK_BYTES, ++idx) {
    let hex = '';
    for (const b of buf.subarray(off, Math.min(buf.length, off + COMPACT_RULE_CHUNK_BYTES)))
      hex += b.toString(16).padStart(2, '0');
    out[`g${idx}`] = hex;
  }
  return out;
}

export function decodeCompactRuleGraph(
  row: Record<string, unknown>,
): Record<string, unknown> | undefined {
  if (typeof row.g0 !== 'string') return undefined;
  let hex = '';
  let ended = false;
  for (let i = 0; i < 8; ++i) {
    const chunk = row[`g${i}`];
    if (chunk === undefined) {
      ended = true;
      continue;
    }
    if (
      ended ||
      typeof chunk !== 'string' ||
      chunk.length === 0 ||
      chunk.length % 2 !== 0 ||
      chunk.length > COMPACT_RULE_CHUNK_BYTES * 2 ||
      !/^[0-9a-f]+$/.test(chunk)
    )
      throw new Error('invalid_embedded_rule');
    hex += chunk;
  }
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; ++i) {
    const v = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    if (Number.isNaN(v)) throw new Error('invalid_embedded_rule');
    bytes[i] = v;
  }
  if (bytes.length < 12 || bytes[0] !== 0x48 || bytes[1] !== 0x52 || bytes[2] !== 1)
    throw new Error('invalid_embedded_rule');
  const mode = WIRE_TO_MODE[(bytes[8] ?? 0) & 0x0f];
  const combineOr = (((bytes[8] ?? 0) >> 4) & 0x01) === 1;
  const trigCount = (bytes[10] ?? 0) & 0x0f;
  const condCount = ((bytes[10] ?? 0) >> 4) & 0x0f;
  const stepCount = bytes[11] ?? 0;
  if (!mode || bytes.length !== 12 + trigCount * 16 + condCount * 14 + stepCount * 14)
    throw new Error('invalid_embedded_rule');

  let pos = 12;
  const triggers: Record<string, unknown>[] = [];
  for (let i = 0; i < trigCount; ++i, pos += 16) {
    const kind = bytes[pos];
    if (kind === TRIG_STATE) {
      const flags = bytes[pos + 1] ?? 0;
      const trig: Record<string, unknown> = {
        type: 'state',
        endpointId: String(getU32(bytes, pos + 4)),
      };
      if (flags & 1) trig.from = getI32(bytes, pos + 8) ? 'on' : 'off';
      if (flags & 2) trig.to = getI32(bytes, pos + 12) ? 'on' : 'off';
      triggers.push(trig);
    } else if (kind === TRIG_TIME) {
      triggers.push({
        type: 'time',
        at: formatHm((bytes[pos + 1] ?? 0) * 60 + (bytes[pos + 2] ?? 0)),
      });
    } else if (kind === TRIG_EVENT) {
      const ep = getU32(bytes, pos + 8);
      triggers.push({
        type: 'event',
        eventType: `event:${getU32(bytes, pos + 4)}`,
        ...(ep > 0 ? { endpointId: String(ep) } : {}),
      });
    } else throw new Error('invalid_embedded_rule');
  }

  const leaves: Record<string, unknown>[] = [];
  for (let i = 0; i < condCount; ++i, pos += 14) {
    const k = bytes[pos] ?? 0;
    leaves.push(
      decodeLeafCondition(
        k,
        bytes[pos + 1] ?? 0,
        bytes[pos + 2] ?? 0,
        getU16(bytes, pos + 4),
        k === COND_STATE ? getU32(bytes, pos + 6) : getU16(bytes, pos + 6),
        k === COND_STATE ? getI32(bytes, pos + 10) : 0,
      ),
    );
  }
  const conditions = combineOr && leaves.length > 0 ? [{ type: 'or', conditions: leaves }] : leaves;

  const actions: Record<string, unknown>[] = [];
  for (let i = 0; i < stepCount; ++i, pos += 14) {
    const kind = bytes[pos] ?? 0;
    if (kind === STEP_DELAY) {
      actions.push({ type: 'delay', durationMs: getU32(bytes, pos + 4) });
    } else if (kind === STEP_CONDITION) {
      const ck = bytes[pos + 1] ?? 0;
      actions.push({
        type: 'condition',
        condition: decodeLeafCondition(
          ck,
          bytes[pos + 2] ?? 0,
          bytes[pos + 3] ?? 0,
          getU16(bytes, pos + 4),
          ck === COND_STATE ? getU32(bytes, pos + 6) : getU16(bytes, pos + 6),
          ck === COND_STATE ? getI32(bytes, pos + 10) : 0,
        ),
      });
    } else if (kind === STEP_SCENE) {
      actions.push({
        type: 'action',
        action: { kind: 'activate_scene', payload: { sceneId: String(getU32(bytes, pos + 4)) } },
      });
    } else if (kind === STEP_DEVICE_CMD) {
      const cmdId = getU16(bytes, pos + 2);
      const ep = String(getU32(bytes, pos + 4));
      const arg = getI32(bytes, pos + 8);
      if (cmdId === CMD_SET_ON_OFF)
        actions.push({
          type: 'action',
          action: {
            kind: 'device_command',
            payload: {
              endpointId: ep,
              capability: 'on_off',
              command: arg ? 'turn_on' : 'turn_off',
            },
          },
        });
      else if (cmdId === CMD_SET_LEVEL)
        actions.push({
          type: 'action',
          action: {
            kind: 'device_command',
            payload: {
              endpointId: ep,
              capability: 'on_off',
              command: 'turn_on',
              parameters: { brightness: arg },
            },
          },
        });
      else if (cmdId === CMD_TOGGLE)
        actions.push({
          type: 'action',
          action: {
            kind: 'device_command',
            payload: { endpointId: ep, capability: 'on_off', command: 'toggle' },
          },
        });
      else throw new Error('invalid_embedded_rule');
    } else throw new Error('invalid_embedded_rule');
  }

  return {
    id: String(row.id),
    name: typeof row.name === 'string' ? row.name : 'Automation ' + row.id,
    enabled: (bytes[3] ?? 0) !== 0,
    mode,
    conditions,
    triggers,
    actions,
  };
}
