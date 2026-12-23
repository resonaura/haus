/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { isRecord, type CompatView } from '../types.js';
import { handleHaRuleManagement } from './hub-ha-rule-management.js';
import { automationToHaConfig, scriptToHaConfig, toHubTriggerList } from './hub-rule-configs.js';
import { toHubCondition, toHubStep, toHubTriggers } from './hub-ha-rule-import.js';
import { handleRuleRpc, searchHubRelated } from './hub-related.js';
import { handleRunsManagement, runsOf } from './rules/runs.js';
import { handleRuleService } from './rules/service.js';
import { writeRule } from './rules/revision.js';
import {
  haMigration,
  ruleRecordArray,
  ruleStepArray,
  validateCompactDraft,
} from './hub-rule-transfer.js';
import {
  targetRuleExists,
  emptyProjectedRules,
  fetchHubRuleLists,
  haTargetToHub,
  projectHubRules,
  rememberFormerEntities,
  ruleOfEntity,
  type HubAutomationsContext,
  type HubRuleLists,
  type HubSceneMember,
} from './hub-rules-projection.js';

export {
  emptyProjectedRules,
  fetchHubRuleLists,
  projectHubRules,
  type HubAutomationRecord,
  type HubAutomationsContext,
  type HubSceneRecord,
  type HubScriptRecord,
  type ProjectedRules,
} from './hub-rules-projection.js';

export class HubRulesBridge {
  private lists: HubRuleLists = { scenes: [], scripts: [], automations: [] };
  private projected = emptyProjectedRules();

  constructor(
    private readonly deps: {
      api: (path: string, init?: { method?: string; body?: unknown }) => Promise<unknown>;
      refresh: () => Promise<void>;
      getView: () => CompatView;
      embeddedRevision?: () => string | undefined;
      isEmbedded?: () => boolean;
    },
  ) {}

  reset(): void {
    this.lists = { scenes: [], scripts: [], automations: [] };
    this.projected = emptyProjectedRules();
  }

  async fetchIfStale(stale: boolean) {
    return stale
      ? fetchHubRuleLists(this.deps.api, this.deps.isEmbedded?.(), this.lists)
      : undefined;
  }

  applyView(deviceView: CompatView, fetched?: typeof this.lists): CompatView {
    if (fetched !== undefined) this.lists = fetched;
    const before = this.projected;
    this.projected = projectHubRules({
      view: deviceView,
      ...this.lists,
      now: new Date().toISOString(),
    });
    rememberFormerEntities(before, this.projected);
    return {
      ...deviceView,
      states: [...deviceView.states, ...this.projected.states],
      entities: [...deviceView.entities, ...this.projected.entities],
    };
  }

  getSceneConfig(entityId?: unknown, sceneId?: unknown): Record<string, unknown> | null {
    const byId = typeof sceneId === 'string' ? this.projected.sceneConfigs.get(sceneId) : undefined;
    if (byId) return byId;
    const mappedId =
      typeof entityId === 'string'
        ? ruleOfEntity(this.projected, 'sceneByEntity', entityId)
        : undefined;
    return mappedId ? (this.projected.sceneConfigs.get(mappedId) ?? null) : null;
  }

  management(input: {
    method?: unknown;
    path?: unknown;
    data?: unknown;
    baseRevision?: unknown;
    createOnly?: unknown;
  }) {
    return handleRuleManagement(input, this.ctx());
  }

  rpc(message: Record<string, unknown>) {
    return handleRuleRpc(message, this.ctx());
  }

  runsOf(answers: readonly unknown[]) {
    return runsOf(this.ctx(), answers);
  }

  callService(message: Record<string, unknown>) {
    return handleRuleService(message, this.ctx());
  }

  private ctx(): HubAutomationsContext {
    return { ...this.deps, getProjected: () => this.projected };
  }
}

/** Handles HA management REST paths for scenes, automations, and scripts against Hub. */
export async function handleRuleManagement(
  input: {
    method?: unknown;
    path?: unknown;
    data?: unknown;
    baseRevision?: unknown;
    createOnly?: unknown;
  },
  ctx: HubAutomationsContext,
): Promise<{ handled: true; result: unknown } | { handled: false }> {
  const path = typeof input.path === 'string' ? input.path : '';
  const method = typeof input.method === 'string' ? input.method.toUpperCase() : 'GET';
  const haRuleManagement = await handleHaRuleManagement(input, ctx);
  if (haRuleManagement.handled) return haRuleManagement;
  const runs = await handleRunsManagement(input, ctx);
  if (runs.handled) return runs;
  if (path === 'haus/rules/scenes') {
    if (method !== 'GET') throw new Error('Scene list access is read-only.');
    return { handled: true, result: await ctx.api('/api/scenes') };
  }
  if (path === 'haus/rules/automations' || path === 'haus/rules/scripts') {
    if (method !== 'GET') throw new Error('Rule list access is read-only.');
    return {
      handled: true,
      result: await ctx.api(path.endsWith('automations') ? '/api/automations' : '/api/scripts'),
    };
  }
  const match = /^config\/(scene|automation|script)\/config\/([a-z0-9_-]{1,128})$/i.exec(path);
  if (!match) return { handled: false };
  const [, kind, rawId] = match;
  const id = decodeURIComponent(rawId);
  const projected = ctx.getProjected();
  const view = ctx.getView();
  const write = (path: string, init: { method: string; body?: unknown }) =>
    writeRule(ctx, path, init, input.baseRevision);
  const revision = ctx.embeddedRevision?.();
  const embedded = ctx.isEmbedded?.() === true;
  if (
    embedded &&
    method === 'POST' &&
    input.createOnly === true &&
    (kind === 'scene' ? projected.scenesById.has(id) : projected.automationsById.has(id))
  )
    throw new Error('config_revision_conflict');
  const envelope = (config: Record<string, unknown>, own?: string) => {
    const read = revision ?? own;
    return read ? { ...config, _hausConfigRevision: read } : config;
  };

  if (kind === 'scene') {
    if (method === 'GET') {
      const cfg = projected.sceneConfigs.get(id);
      if (!cfg) throw new Error('Scene configuration was not found on this Hub.');
      return { handled: true, result: envelope(cfg, projected.scenesById.get(id)?.revision) };
    }
    if (method === 'DELETE') {
      await write(`/api/scenes/${encodeURIComponent(id)}`, { method: 'DELETE' });
      await ctx.refresh();
      return { handled: true, result: { result: 'ok' } };
    }
    if (method === 'POST') {
      const body = isRecord(input.data) ? input.data : {};
      const entities = isRecord(body.entities) ? body.entities : {};
      const members: HubSceneMember[] = Object.entries(entities).map(([entityId, value]) => ({
        endpointId: view.bindings.get(entityId)?.endpointId ?? entityId,
        targetState: haTargetToHub(value, embedded),
      }));
      const roomIds = new Set(
        Object.keys(entities)
          .map((entityId) => {
            const devId = view.bindings.get(entityId)?.deviceId;
            return devId ? view.devices.find((d) => d.id === devId)?.area_id : undefined;
          })
          .filter((room): room is string => typeof room === 'string' && room.length > 0),
      );
      const roomId =
        typeof body.room_id === 'string' && body.room_id
          ? body.room_id
          : roomIds.size === 1
            ? [...roomIds][0]
            : undefined;
      const haEntityId = body.haEntityId;
      if (
        haEntityId !== undefined &&
        (typeof haEntityId !== 'string' || !/^scene\.[a-z0-9_]+$/.test(haEntityId))
      ) {
        throw new Error('The source scene entity ID is invalid.');
      }
      await write('/api/scenes', {
        method: 'POST',
        body: {
          id,
          name: String(body.name ?? id).trim(),
          ...(typeof body.icon === 'string' && body.icon ? { icon: body.icon } : {}),
          ...(roomId ? { roomId } : {}),
          members,
          metadata: {
            haEntities: entities,
            ...(typeof haEntityId === 'string' ? { haEntityId } : {}),
          },
        },
      });
      await ctx.refresh();
      return { handled: true, result: { result: 'ok' } };
    }
  }

  if (kind === 'automation') {
    if (method === 'GET') {
      const rule = projected.automationsById.get(id);
      if (!rule) throw new Error('Automation configuration was not found on this Hub.');
      if (embedded && rule.readOnly) throw new Error('automation_read_only');
      return {
        handled: true,
        result: envelope(
          automationToHaConfig(rule, view, embedded ? projected.sceneByEntity : undefined),
          rule.revision,
        ),
      };
    }
    if (method === 'DELETE') {
      await write(`/api/automations/${encodeURIComponent(id)}`, { method: 'DELETE' });
      await ctx.refresh();
      return { handled: true, result: { result: 'ok' } };
    }
    if (method === 'POST') {
      const body = isRecord(input.data) ? input.data : {};
      const migration = haMigration(body, 'automation');
      if (embedded) {
        if (projected.automationsById.get(id)?.readOnly) throw new Error('unsupported_automation');
        validateCompactDraft(body, id);
      }
      const strict = migration !== undefined || embedded;
      const triggerInput = body.triggers ?? body.trigger;
      const triggerBlocks = ruleRecordArray(triggerInput, strict, 'automation_trigger_required');
      const triggers = strict
        ? triggerBlocks.flatMap((block) => toHubTriggers(block, view))
        : triggerBlocks.flatMap((block) => toHubTriggerList(block, view));
      if (strict && triggers.length === 0) throw new Error('automation_trigger_required');
      const conditionInput = body.conditions ?? body.condition;
      const conditionBlocks =
        conditionInput === undefined
          ? []
          : ruleRecordArray(conditionInput, strict, 'unsupported_automation_condition');
      const conditions = conditionBlocks
        .map((block) => toHubCondition(block, view, strict))
        .filter((item): item is Record<string, unknown> => item !== null);
      const actionInput = body.actions ?? body.action;
      const actionBlocks = ruleStepArray(actionInput, strict);
      const actions = actionBlocks
        .map((block) => toHubStep(block, ctx, strict))
        .filter((item): item is Record<string, unknown> => item !== null);
      const existing = projected.automationsById.get(id);
      if (migration && (existing || (await targetRuleExists(ctx, 'automation', id))))
        throw new Error('automation_import_target_exists');
      if (strict && actions.length === 0) throw new Error('automation_action_required');
      const existingMigration = isRecord(existing?.metadata?.migration)
        ? existing.metadata.migration
        : undefined;
      if (
        !strict &&
        existingMigration?.source === 'home_assistant' &&
        typeof existingMigration.cutoverAt !== 'string' &&
        body.initial_state === true
      ) {
        throw new Error('automation_import_not_cut_over');
      }
      const enabled = migration
        ? false
        : typeof body.initial_state === 'boolean'
          ? body.initial_state
          : (existing?.enabled ?? false);
      const haConfig = { ...body };
      delete haConfig._hausMigration;
      await write('/api/automations', {
        method: 'POST',
        body: {
          id,
          name: String(body.alias ?? body.name ?? id).trim(),
          ...(typeof body.description === 'string' ? { description: body.description } : {}),
          enabled,
          mode: typeof body.mode === 'string' ? body.mode : 'single',
          triggers,
          conditions,
          actions,
          metadata: {
            ...existing?.metadata,
            haConfig,
            ...(migration
              ? {
                  haEntityId: migration.sourceEntityId,
                  migration: {
                    source: 'home_assistant',
                    sourceEntityId: migration.sourceEntityId,
                    sourceEnabled: migration.sourceEnabled,
                  },
                }
              : {}),
          },
        },
      });
      await ctx.refresh();
      return { handled: true, result: { result: 'ok' } };
    }
  }

  if (kind === 'script') {
    if (method === 'GET') {
      const script = projected.scriptsById.get(id);
      if (!script) throw new Error('Script configuration was not found on this Hub.');
      return { handled: true, result: envelope(scriptToHaConfig(script, view), script.revision) };
    }
    if (method === 'DELETE') {
      await write(`/api/scripts/${encodeURIComponent(id)}`, { method: 'DELETE' });
      await ctx.refresh();
      return { handled: true, result: { result: 'ok' } };
    }
    if (method === 'POST') {
      const body = isRecord(input.data) ? input.data : {};
      const migration = haMigration(body, 'script');
      const strict = migration !== undefined;
      const stepInput = body.sequence ?? body.steps;
      const steps = ruleStepArray(stepInput, strict)
        .map((block) => toHubStep(block, ctx, strict))
        .filter((item): item is Record<string, unknown> => item !== null);
      if (strict && steps.length === 0) throw new Error('script_steps_required');
      const existing = projected.scriptsById.get(id);
      if (strict && (existing || (await targetRuleExists(ctx, 'script', id))))
        throw new Error('script_import_target_exists');
      const haConfig = { ...body };
      delete haConfig._hausMigration;
      await write('/api/scripts', {
        method: 'POST',
        body: {
          id,
          name: String(body.alias ?? body.name ?? id).trim(),
          ...(typeof body.description === 'string' ? { description: body.description } : {}),
          mode: typeof body.mode === 'string' ? body.mode : 'single',
          steps,
          metadata: {
            ...existing?.metadata,
            haConfig,
            ...(migration
              ? {
                  haEntityId: migration.sourceEntityId,
                  migration: {
                    source: 'home_assistant',
                    sourceEntityId: migration.sourceEntityId,
                  },
                }
              : {}),
          },
        },
      });
      await ctx.refresh();
      return { handled: true, result: { result: 'ok' } };
    }
  }

  return { handled: false };
}

export { handleRuleRpc, handleRuleService, searchHubRelated };
