/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { isRecord } from '../record.js';
import type { CapabilityId, CapabilityNegotiator } from '../capabilities/index.js';
import type { ClientSessionView } from '../auth/index.js';

type Api = (path: string, init?: { method?: string; body?: unknown }) => Promise<unknown>;

export function readEmbeddedConfigRevision(value: unknown): string | undefined {
  if (!isRecord(value)) return;
  return asConfigRevision(value.configRevision);
}

export function asConfigRevision(value: unknown): string | undefined {
  return typeof value === 'string' && /^\d{1,19}$/.test(value) ? value : undefined;
}

export function withEmbeddedConfigRevision(path: string, baseRevision: unknown): string {
  const revision = asConfigRevision(baseRevision);
  if (!revision) throw new Error('config_revision_required');
  return path + (path.includes('?') ? '&' : '?') + 'ifConfig=' + revision;
}

/** Match only compact Hub API operations. Never forward a path or credentials to another origin. */
const route =
  /^\/api\/(?:status|availability|diagnostics|preferences|capabilities|states|auth\/(?:identity|session|pairing-requests(?:\/(?:approve|dismiss))?)|sync\/(?:heads|changes|snapshot)|devices(?:\/\d+(?:\/command)?)?|endpoints|rooms(?:\/[a-zA-Z0-9_-]+)?|groups(?:\/[a-zA-Z0-9_-]+)?|scenes(?:\/\d+(?:\/activate)?)?|automations(?:\/[a-zA-Z0-9_-]{1,44})?|schedules(?:\/\d+)?|actions(?:\/(?:scenes\/)?\d+(?:\/cancel)?)?|integrations\/mqtt|commissioning\/(?:hap|matter|requests|integrations))$/;

function feature(path: string): CapabilityId {
  if (path.startsWith('/api/rooms')) return 'home.rooms';
  if (path.startsWith('/api/groups')) return 'home.groups';
  if (path.startsWith('/api/scenes')) return 'home.scenes';
  if (path.startsWith('/api/automations')) return 'automation.execute';
  if (path.startsWith('/api/schedules')) return 'automation.schedule';
  if (path === '/api/diagnostics') return 'system.diagnostics';
  if (path === '/api/preferences') return 'hub.preferences';
  if (path === '/api/commissioning/matter') return 'protocol.matter.controller';
  if (path === '/api/commissioning/hap') return 'protocol.homekit.ip';
  if (path === '/api/integrations/mqtt') return 'protocol.mqtt.client';
  if (path.startsWith('/api/commissioning/')) return 'device.commissioning';
  if (path.startsWith('/api/auth/pairing-requests')) return 'security.clientPairing';
  return 'hub.core';
}

function numericId(value: unknown) {
  if (
    (typeof value !== 'number' && typeof value !== 'string') ||
    !/^[1-9]\d{0,9}$/.test(String(value)) ||
    Number(value) > 0xffffffff
  )
    throw new Error('numeric_hub_id_required');
  return Number(value);
}
function ruleId(value: unknown) {
  if (typeof value === 'string' && !/^\d+$/.test(value)) {
    if (!/^[a-zA-Z0-9_-]{1,44}$/.test(value)) throw new Error('invalid_automation_id');
    return value;
  }
  return numericId(value);
}
function binary(value: unknown) {
  if (value === 'on' || value === 1 || value === true) return 1;
  if (value === 'off' || value === 0 || value === false) return 0;
  throw new Error('unsupported_binary_value');
}
// The embedded wire schema has exactly one trigger and one step. Never drop
// conditions, durations or extra targets on the way to a smaller controller.
function encodeRule(id: number | string, rule: Record<string, unknown>) {
  const { triggers, conditions, actions, enabled, mode } = rule;
  if (
    !Array.isArray(triggers) ||
    triggers.length !== 1 ||
    !isRecord(triggers[0]) ||
    triggers[0].type !== 'state' ||
    Object.keys(triggers[0]).some(
      (key) => !['type', 'endpointId', 'to', 'property'].includes(key),
    ) ||
    !(
      triggers[0].property === undefined ||
      triggers[0].property === 'state' ||
      triggers[0].property === 'on_off'
    ) ||
    !Array.isArray(actions) ||
    actions.length !== 1 ||
    !isRecord(actions[0]) ||
    actions[0].type !== 'action' ||
    !isRecord(actions[0].action) ||
    !isRecord(actions[0].action.payload) ||
    (conditions !== undefined && (!Array.isArray(conditions) || conditions.length)) ||
    (mode !== undefined && mode !== 'single') ||
    typeof enabled !== 'boolean' ||
    (typeof id === 'number' && id & 0x40000000) ||
    rule.readOnly === true ||
    Object.keys(actions[0]).some((key) => key !== 'action' && key !== 'type') ||
    Object.keys(actions[0].action).some((key) => key !== 'kind' && key !== 'payload') ||
    (isRecord(rule.metadata) && rule.metadata.migration)
  )
    throw new Error('unsupported_automation');
  const { kind, payload } = actions[0].action;
  const base = {
    id,
    enabled,
    ...(typeof rule.name === 'string' ? { name: rule.name } : {}),
    triggerEndpointId: numericId(triggers[0].endpointId),
    triggerTo: binary(triggers[0].to),
  };
  if (kind === 'activate_scene' && Object.keys(payload).length === 1)
    return { ...base, sceneId: numericId(payload.sceneId) };
  if (
    kind !== 'device_command' ||
    Object.keys(payload).some(
      (key) => !['endpointId', 'command', 'capability', 'parameters'].includes(key),
    ) ||
    (payload.capability !== undefined && payload.capability !== 'on_off') ||
    (payload.command !== 'turn_on' && payload.command !== 'turn_off') ||
    (payload.parameters !== undefined &&
      (!isRecord(payload.parameters) || Object.keys(payload.parameters).length))
  )
    throw new Error('unsupported_automation_action');
  return {
    ...base,
    actionEndpointId: numericId(payload.endpointId),
    actionValue: payload.command === 'turn_on' ? 1 : 0,
  };
}
function decodeRule(row: Record<string, unknown>) {
  const action =
    row.sceneId !== undefined
      ? { kind: 'activate_scene', payload: { sceneId: String(row.sceneId) } }
      : {
          kind: 'device_command',
          payload: {
            endpointId: String(row.actionEndpointId),
            capability: 'on_off',
            command: row.actionValue ? 'turn_on' : 'turn_off',
          },
        };
  return {
    id: String(row.id),
    name: typeof row.name === 'string' ? row.name : 'Automation ' + row.id,
    ...(row.readOnly ? { readOnly: true } : {}),
    enabled: row.enabled,
    mode: 'single',
    conditions: [],
    triggers:
      row.triggerEndpointId === undefined
        ? []
        : [
            {
              type: 'state',
              endpointId: String(row.triggerEndpointId),
              to: row.triggerTo ? 'on' : 'off',
            },
          ],
    actions:
      row.sceneId === undefined && row.actionEndpointId === undefined
        ? []
        : [{ type: 'action', action }],
  };
}

export async function embeddedOperation(
  api: Api,
  capabilities: CapabilityNegotiator,
  role: ClientSessionView['clientRole'] | undefined,
  path: string,
  init: { method?: string; body?: unknown } = {},
) {
  const method = (init.method ?? 'GET').toUpperCase();
  const [base, query = ''] = path.split('?');
  if (
    !route.test(base) ||
    path.split('?').length > 2 ||
    !['GET', 'POST', 'PATCH', 'DELETE'].includes(method) ||
    path.includes('#') ||
    path.includes('\\')
  )
    throw new Error('unsupported_embedded_route');
  const operational = /\/(command|activate|cancel)$/.test(base);
  const privileged =
    base === '/api/diagnostics' ||
    base.startsWith('/api/auth/pairing-requests') ||
    base.startsWith('/api/commissioning/');
  if (
    !role ||
    (role !== 'admin' && (privileged || (method !== 'GET' && !(operational && role === 'member'))))
  )
    throw new Error('insufficient_role');
  const id = feature(base);
  const view = capabilities.view(id);
  if (
    view.presentation !== 'local' &&
    !(view.presentation === 'setup' && id === 'protocol.mqtt.client')
  )
    throw new Error(
      view.presentation === 'unavailable' ? 'capability_unavailable' : 'capability_unsupported',
    );
  if (base === '/api/preferences' && !query) {
    const read = async () => {
      const doc = await api('/api/preferences?envelope=1');
      if (!isRecord(doc) || typeof doc.revision !== 'string' || !isRecord(doc.value))
        throw new Error('invalid_preferences');
      return { revision: doc.revision, value: doc.value, updatedAt: 0 };
    };
    if (method === 'GET') return read();
    if (method === 'PATCH' && isRecord(init.body) && isRecord(init.body.patch)) {
      const current = await read();
      if (current.revision !== init.body.baseRevision) return { ...current, conflict: true };
      try {
        await api('/api/preferences?ifConfig=' + current.revision, {
          method,
          body: { ...current.value, ...init.body.patch },
        });
      } catch (error) {
        if (error instanceof Error && Reflect.get(error, 'status') === 409)
          return { ...(await read()), conflict: true };
        throw error;
      }
      return read();
    }
  }
  if (method === 'POST' && base.endsWith('/activate')) {
    return api(base + '?async=1', init);
  }
  if (method === 'POST' && base.endsWith('/command') && isRecord(init.body)) {
    const { parameters: params, ...command } = init.body;
    if (params !== undefined && !isRecord(params)) throw new Error('unsupported_device_parameters');
    if (isRecord(params) && Object.keys(params).length) {
      if (
        Object.keys(params).some((key) => key !== 'brightness') ||
        !Number.isInteger(params.brightness) ||
        init.body.command !== 'turn_on'
      )
        throw new Error('unsupported_device_parameters');
      return api(path, {
        method,
        body: { ...command, command: 'setLevel', value: params.brightness },
      });
    }
    if (params) init = { ...init, body: command };
  }
  if (method !== 'GET') {
    if (query && !/^(?:ifConfig=\d+|async=1)$/.test(query))
      throw new Error('invalid_embedded_query');
    const data = init.body;
    if ((base === '/api/scenes' || base === '/api/automations') && isRecord(data)) {
      const id = base === '/api/automations' ? ruleId(data.id) : numericId(data.id);
      if (base === '/api/automations' && ('triggers' in data || 'actions' in data))
        return api(path, { method, body: encodeRule(id, data) });
      if (base === '/api/scenes' && Array.isArray(data.members)) {
        if (isRecord(data.metadata) && data.metadata.haEntityId)
          throw new Error('unsupported_scene_import');
        return api(path, { method, body: { id, name: data.name, members: data.members } });
      }
      return api(path, { method, body: { ...data, id } });
    }
    return api(path, init);
  }
  const body = await api(path, init);
  if (!isRecord(body)) throw new Error('invalid_embedded_response');
  const key = base.slice(5);
  if (!['devices', 'scenes', 'automations'].includes(key)) return body;
  if (!Array.isArray(body[key])) throw new Error('invalid_embedded_page');
  const rows: unknown[] = [...body[key]];
  let after = body.after;
  for (let n = 0; after !== undefined; ++n) {
    if (n >= 64 || typeof after !== 'string' || !/^\d+\.\d+$/.test(after))
      throw new Error('invalid_embedded_cursor');
    const page = await api(base + '?after=' + after);
    if (!isRecord(page) || !Array.isArray(page[key])) throw new Error('invalid_embedded_page');
    rows.push(...page[key]);
    after = page.after;
  }
  return {
    [key]: rows.map((item) => {
      if (!isRecord(item) || key === 'devices') return item;
      if (key === 'automations') return decodeRule(item);
      return { ...item, id: String(item.id) };
    }),
  };
}
