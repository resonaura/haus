/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { slug } from '../entities.js';
import { isRecord, type CompatEntity, type CompatView, type EntityBinding } from '../types.js';

export interface HubSceneMember {
  endpointId: string;
  targetState: Record<string, unknown>;
  transitionSeconds?: number;
}

export interface HubSceneRecord {
  /** Name of this content, from a hub that takes conditional changes. */
  readonly revision?: string;
  id: string;
  name: string;
  description?: string;
  icon?: string;
  roomId?: string;
  members: HubSceneMember[];
  metadata?: Record<string, unknown>;
}

export interface HubScriptRecord {
  /** Name of this content, from a hub that takes conditional changes. */
  readonly revision?: string;
  id: string;
  name: string;
  description?: string;
  icon?: string;
  mode?: string;
  steps: Array<Record<string, unknown>>;
  metadata?: Record<string, unknown>;
}

export interface HubAutomationRecord {
  /** Name of this content, from a hub that takes conditional changes. */
  readonly revision?: string;
  readonly readOnly?: boolean;
  id: string;
  name: string;
  description?: string;
  enabled: boolean;
  mode?: string;
  triggers: Array<Record<string, unknown>>;
  conditions?: Array<Record<string, unknown>>;
  actions: Array<Record<string, unknown>>;
  metadata?: Record<string, unknown>;
}

export interface ProjectedRules {
  states: CompatEntity[];
  entities: Record<string, unknown>[];
  sceneByEntity: Map<string, string>;
  scriptByEntity: Map<string, string>;
  automationByEntity: Map<string, string>;
  scenesById: Map<string, HubSceneRecord>;
  scriptsById: Map<string, HubScriptRecord>;
  automationsById: Map<string, HubAutomationRecord>;
  sceneConfigs: Map<string, Record<string, unknown>>;
  /** Entities that rules had before they were renamed. */
  former: Map<string, string>;
}

export interface HubAutomationsContext {
  api: (path: string, init?: { method?: string; body?: unknown }) => Promise<unknown>;
  refresh: () => Promise<void>;
  getView: () => CompatView;
  getProjected: () => ProjectedRules;
  embeddedRevision?: () => string | undefined;
  isEmbedded?: () => boolean;
}

const DOMAIN_PRIORITY = new Map(
  ['light', 'switch', 'climate', 'water_heater', 'cover', 'lock', 'fan', 'media_player'].map(
    (domain, idx) => [domain, idx],
  ),
);

export function emptyProjectedRules(): ProjectedRules {
  return {
    states: [],
    entities: [],
    sceneByEntity: new Map(),
    scriptByEntity: new Map(),
    automationByEntity: new Map(),
    scenesById: new Map(),
    scriptsById: new Map(),
    automationsById: new Map(),
    sceneConfigs: new Map(),
    former: new Map(),
  };
}

export function buildEndpointEntityMap(
  bindings: Map<string, EntityBinding>,
): Map<string, { entityId: string; binding: EntityBinding }> {
  const out = new Map<string, { entityId: string; binding: EntityBinding }>();
  for (const [entityId, binding] of bindings) {
    const existing = out.get(binding.endpointId);
    const nextRank = DOMAIN_PRIORITY.get(binding.domain) ?? 99;
    const prevRank = existing ? (DOMAIN_PRIORITY.get(existing.binding.domain) ?? 99) : 100;
    if (!existing || nextRank < prevRank) out.set(binding.endpointId, { entityId, binding });
  }
  return out;
}

function uniqueEntityId(
  domain: string,
  name: string,
  fallbackId: string,
  used: Set<string>,
): string {
  const base = slug(name) || slug(fallbackId) || 'item';
  let id = `${domain}.${base}`;
  for (let n = 2; used.has(id); n += 1) id = `${domain}.${base}_${n}`;
  used.add(id);
  return id;
}

function sourceRuleEntityId(
  kind: 'automation' | 'script',
  metadata: Record<string, unknown> | undefined,
): string | undefined {
  const migration = isRecord(metadata?.migration) ? metadata.migration : undefined;
  const value =
    typeof metadata?.haEntityId === 'string' ? metadata.haEntityId : migration?.sourceEntityId;
  return typeof value === 'string' && new RegExp(`^${kind}\\.[a-z0-9_]+$`).test(value)
    ? value
    : undefined;
}

export function hubTargetToHa(
  targetState: Record<string, unknown>,
  extras?: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = isRecord(extras) ? { ...extras } : {};
  if (typeof targetState.on_off === 'boolean') out.state = targetState.on_off ? 'on' : 'off';
  else if (typeof targetState.hvac_mode === 'string') out.state = targetState.hvac_mode;
  else if (typeof targetState.lock_state === 'string') out.state = targetState.lock_state;
  else if (typeof targetState.cover_position === 'number') {
    out.state = targetState.cover_position > 0 ? 'open' : 'closed';
    out.current_position = targetState.cover_position;
  } else if (typeof targetState.state === 'string') out.state = targetState.state;
  if (typeof targetState.brightness === 'number') out.brightness = targetState.brightness;
  if (typeof targetState.color_temp_kelvin === 'number')
    out.color_temp_kelvin = targetState.color_temp_kelvin;
  if (isRecord(targetState.color)) {
    const { r, g, b } = targetState.color;
    if (typeof r === 'number' && typeof g === 'number' && typeof b === 'number')
      out.rgb_color = [r, g, b];
  }
  if (Array.isArray(targetState.hs_color)) out.hs_color = targetState.hs_color;
  if (typeof targetState.target_temperature === 'number')
    out.temperature = targetState.target_temperature;
  if (typeof targetState.fan_speed === 'number') out.percentage = targetState.fan_speed;
  if (typeof targetState.effect === 'string') out.effect = targetState.effect;
  return out;
}

export function haTargetToHub(target: unknown, compact = false): Record<string, unknown> {
  if (
    compact &&
    target !== 'on' &&
    target !== 'off' &&
    (!isRecord(target) ||
      Object.keys(target).some((k) => k !== 'state' && k !== 'brightness') ||
      ('state' in target && target.state !== 'on' && target.state !== 'off') ||
      ('brightness' in target && !Number.isInteger(target.brightness)))
  )
    throw new Error('unsupported_scene_target');
  if (typeof target === 'string') return { on_off: target === 'on' || target === 'open' };
  if (!isRecord(target)) return {};
  const out: Record<string, unknown> = {};
  if (typeof target.state === 'string') {
    if (target.state === 'on' || target.state === 'off') out.on_off = target.state === 'on';
    else if (target.state === 'open' || target.state === 'closed') {
      if (typeof target.current_position !== 'number') {
        out.cover_position = target.state === 'open' ? 100 : 0;
      }
    } else if (target.state === 'locked' || target.state === 'unlocked') {
      out.lock_state = target.state;
    } else {
      out.hvac_mode = target.state;
    }
  }
  if (typeof target.current_position === 'number') out.cover_position = target.current_position;
  if (typeof target.brightness === 'number') out.brightness = Math.round(target.brightness);
  if (typeof target.color_temp_kelvin === 'number')
    out.color_temp_kelvin = Math.round(target.color_temp_kelvin);
  if (Array.isArray(target.rgb_color) && target.rgb_color.length === 3) {
    out.color = {
      r: Number(target.rgb_color[0]),
      g: Number(target.rgb_color[1]),
      b: Number(target.rgb_color[2]),
    };
  }
  if (Array.isArray(target.hs_color)) out.hs_color = target.hs_color;
  if (typeof target.temperature === 'number') out.target_temperature = target.temperature;
  if (typeof target.percentage === 'number') out.fan_speed = target.percentage;
  if (typeof target.effect === 'string') out.effect = target.effect;
  return out;
}

function findSavedSceneTarget(
  savedEntities: Record<string, unknown>,
  endpointId: string,
  targetEntity: string,
): Record<string, unknown> | undefined {
  if (isRecord(savedEntities[targetEntity])) return savedEntities[targetEntity];
  if (targetEntity !== endpointId) return undefined;
  for (const [key, value] of Object.entries(savedEntities)) {
    if (!isRecord(value)) continue;
    if (endpointId === `ep_${key}` || endpointId.endsWith(`:${key}`)) return value;
  }
  return undefined;
}

/** Projects Hub scenes, scripts, and automations into desktop compat entities & states. */
export function projectHubRules(input: {
  view: CompatView;
  scenes: HubSceneRecord[];
  scripts: HubScriptRecord[];
  automations: HubAutomationRecord[];
  now: string;
}): ProjectedRules {
  const { view, scenes, scripts, automations, now } = input;
  const used = new Set(view.states.map((s) => s.entity_id));
  const endpointMap = buildEndpointEntityMap(view.bindings);
  const out = emptyProjectedRules();

  for (const scene of scenes) {
    if (!scene?.id || !scene?.name) continue;
    out.scenesById.set(scene.id, scene);
    const sourceEntityId =
      typeof scene.metadata?.haEntityId === 'string' &&
      /^scene\.[a-z0-9_]+$/.test(scene.metadata.haEntityId)
        ? scene.metadata.haEntityId
        : undefined;
    const entityId =
      sourceEntityId && !used.has(sourceEntityId)
        ? sourceEntityId
        : uniqueEntityId('scene', scene.name, scene.id, used);
    used.add(entityId);
    out.sceneByEntity.set(entityId, scene.id);
    const savedEntities = isRecord(scene.metadata?.haEntities) ? scene.metadata.haEntities : {};
    const entitiesMap: Record<string, Record<string, unknown>> = {};
    for (const member of scene.members ?? []) {
      const targetEntity = endpointMap.get(member.endpointId)?.entityId ?? member.endpointId;
      const saved = findSavedSceneTarget(savedEntities, member.endpointId, targetEntity);
      entitiesMap[targetEntity] = hubTargetToHa(member.targetState ?? {}, saved);
    }
    out.sceneConfigs.set(scene.id, {
      id: scene.id,
      name: scene.name,
      ...(scene.icon ? { icon: scene.icon } : {}),
      ...(scene.roomId ? { room_id: scene.roomId } : {}),
      ...(sourceEntityId ? { haEntityId: sourceEntityId } : {}),
      entities: entitiesMap,
    });
    out.states.push({
      entity_id: entityId,
      state: 'scening',
      attributes: {
        id: scene.id,
        friendly_name: scene.name,
        ...(scene.icon ? { icon: scene.icon } : {}),
        ...(scene.roomId ? { room_id: scene.roomId } : {}),
        entity_id: Object.keys(entitiesMap),
        entities: entitiesMap,
      },
      last_changed: now,
      last_updated: now,
    });
    out.entities.push({
      entity_id: entityId,
      device_id: null,
      area_id: scene.roomId ?? null,
      name: null,
      original_name: scene.name,
      platform: 'haus',
      unique_id: scene.id,
    });
  }

  for (const script of scripts) {
    if (!script?.id || !script?.name) continue;
    out.scriptsById.set(script.id, script);
    const sourceEntityId = sourceRuleEntityId('script', script.metadata);
    const entityId =
      sourceEntityId && !used.has(sourceEntityId)
        ? sourceEntityId
        : uniqueEntityId('script', script.name, script.id, used);
    used.add(entityId);
    out.scriptByEntity.set(entityId, script.id);
    out.states.push({
      entity_id: entityId,
      state: 'off',
      attributes: {
        id: script.id,
        friendly_name: script.name,
        mode: script.mode ?? 'single',
        ...(script.icon ? { icon: script.icon } : {}),
      },
      last_changed: now,
      last_updated: now,
    });
    out.entities.push({
      entity_id: entityId,
      device_id: null,
      area_id: null,
      name: null,
      original_name: script.name,
      platform: 'haus',
      unique_id: script.id,
    });
  }

  for (const rule of automations) {
    if (!rule?.id || !rule?.name) continue;
    out.automationsById.set(rule.id, rule);
    const sourceEntityId = sourceRuleEntityId('automation', rule.metadata);
    const migration = isRecord(rule.metadata?.migration) ? rule.metadata.migration : undefined;
    const entityId =
      sourceEntityId && !used.has(sourceEntityId)
        ? sourceEntityId
        : uniqueEntityId('automation', rule.name, rule.id, used);
    used.add(entityId);
    out.automationByEntity.set(entityId, rule.id);
    out.states.push({
      entity_id: entityId,
      state: rule.enabled === false ? 'off' : 'on',
      attributes: {
        id: rule.id,
        friendly_name: rule.name,
        ...(rule.readOnly ? { read_only: true } : {}),
        mode: rule.mode ?? 'single',
        ...(rule.description ? { description: rule.description } : {}),
        ...(migration?.source === 'home_assistant'
          ? {
              haus_migration_source: 'home_assistant',
              haus_migration_source_enabled: migration.sourceEnabled === true,
              ...(sourceEntityId ? { haus_migration_source_entity_id: sourceEntityId } : {}),
              ...(typeof migration.cutoverAt === 'string'
                ? { haus_migration_source_cutover_at: migration.cutoverAt }
                : {}),
              ...(typeof migration.sourceRemovedAt === 'string'
                ? { haus_migration_source_removed_at: migration.sourceRemovedAt }
                : {}),
            }
          : {}),
      },
      last_changed: now,
      last_updated: now,
    });
    out.entities.push({
      entity_id: entityId,
      device_id: null,
      area_id: null,
      name: null,
      original_name: rule.name,
      platform: 'haus',
      unique_id: rule.id,
    });
  }

  return out;
}

/**
 * An entity of a rule is named after it, so a rename gives it another one. A screen that still
 * shows the former name means the same rule, until the rule is gone or another one has the name.
 */
export function rememberFormerEntities(before: ProjectedRules, now: ProjectedRules): void {
  const kinds = [
    ['sceneByEntity', 'scenesById'],
    ['scriptByEntity', 'scriptsById'],
    ['automationByEntity', 'automationsById'],
  ] as const;
  for (const [entities, rules] of kinds)
    for (const [entity, id] of [...before.former, ...before[entities]])
      if (
        entity.startsWith(ENTITY_PREFIX[entities]) &&
        !now[entities].has(entity) &&
        now[rules].has(id)
      )
        now.former.set(entity, id);
}

const ENTITY_PREFIX = {
  sceneByEntity: 'scene.',
  scriptByEntity: 'script.',
  automationByEntity: 'automation.',
} as const;

/** The rule that an entity stands for, by the name it has or had. */
export function ruleOfEntity(
  projected: ProjectedRules,
  entities: keyof typeof ENTITY_PREFIX,
  entityId: string,
): string | undefined {
  const id = projected[entities].get(entityId);
  if (id) return id;
  return entityId.startsWith(ENTITY_PREFIX[entities]) ? projected.former.get(entityId) : undefined;
}

export interface HubRuleLists {
  readonly scenes: HubSceneRecord[];
  readonly scripts: HubScriptRecord[];
  readonly automations: HubAutomationRecord[];
}

/**
 * Reads the rules of a home. A list that could not be read stays as it was: a network that goes
 * away in the middle does not take the scenes and automations of a home off the screen.
 */
export async function fetchHubRuleLists(
  api: HubAutomationsContext['api'],
  embedded = false,
  before: HubRuleLists = { scenes: [], scripts: [], automations: [] },
): Promise<HubRuleLists> {
  const read = async <K extends keyof HubRuleLists>(key: K): Promise<HubRuleLists[K]> => {
    const body = await (embedded ? api(`/api/${key}`) : api(`/api/${key}`).catch(() => undefined));
    if (body === undefined) return before[key];
    const list = isRecord(body) && Array.isArray(body[key]) ? body[key] : [];
    return list as HubRuleLists[K];
  };
  const [scenes, scripts, automations] = await Promise.all([
    read('scenes'),
    embedded ? before.scripts : read('scripts'),
    read('automations'),
  ]);
  return { scenes, scripts, automations };
}

export async function targetRuleExists(
  ctx: HubAutomationsContext,
  kind: 'automation' | 'script',
  id: string,
): Promise<boolean> {
  const listKey = kind === 'automation' ? 'automations' : 'scripts';
  const response: unknown = await ctx.api(`/api/${listKey}`);
  const body = isRecord(response) ? response[listKey] : undefined;
  if (!Array.isArray(body))
    throw new Error(`Haus could not verify current ${kind}s before import.`);
  return body.some((item) => isRecord(item) && item.id === id);
}

export function targetEntityIds(target: unknown): string[] {
  if (!isRecord(target)) return [];
  if (typeof target.entity_id === 'string') return [target.entity_id];
  return Array.isArray(target.entity_id)
    ? target.entity_id.filter((item): item is string => typeof item === 'string')
    : [];
}
