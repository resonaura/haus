/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { translateService } from '../../commands.js';
import { isRecord } from '../../types.js';
import {
  ruleOfEntity,
  targetEntityIds,
  type HubAutomationsContext,
} from '../hub-rules-projection.js';
import type { RunOutcome } from '@haus/core/automation';
import { enableRule } from './revision.js';
import { runsOf } from './runs.js';

/** Executes `scene`, `script`, and `automation` service calls against Hub APIs, and says how it went. */
export async function handleRuleService(
  message: Record<string, unknown>,
  ctx: HubAutomationsContext,
): Promise<{ readonly runs: readonly RunOutcome[] } | null> {
  const domain = typeof message.domain === 'string' ? message.domain : '';
  const service = typeof message.service === 'string' ? message.service : '';
  const data = isRecord(message.service_data) ? message.service_data : {};
  const projected = ctx.getProjected();
  const view = ctx.getView();

  if (domain === 'scene' && service === 'apply' && isRecord(data.entities)) {
    for (const [entityId, rawTarget] of Object.entries(data.entities)) {
      const binding = view.bindings.get(entityId);
      if (!binding) continue;
      const targetObj = isRecord(rawTarget) ? rawTarget : { state: rawTarget };
      const svc =
        targetObj.state === 'off'
          ? 'turn_off'
          : targetObj.state === 'closed'
            ? 'close_cover'
            : targetObj.state === 'open'
              ? 'open_cover'
              : targetObj.state === 'locked'
                ? 'lock'
                : targetObj.state === 'unlocked'
                  ? 'unlock'
                  : binding.domain === 'climate'
                    ? targetObj.temperature !== undefined
                      ? 'set_temperature'
                      : 'set_hvac_mode'
                    : 'turn_on';
      const serviceData: Record<string, unknown> = { ...targetObj };
      delete serviceData.state;
      if (binding.domain === 'climate' && svc === 'set_hvac_mode') {
        serviceData.hvac_mode = targetObj.state;
      }
      const cmds = translateService(
        view.bindings,
        {
          domain: binding.domain,
          service: svc,
          target: { entity_id: entityId },
          service_data: serviceData,
        },
        (id) => view.states.some((s) => s.entity_id === id && s.state === 'on'),
      );
      for (const { deviceId, ...cmdBody } of cmds) {
        await ctx.api(`/api/devices/${encodeURIComponent(deviceId)}/command`, {
          method: 'POST',
          body: cmdBody,
        });
      }
    }
    return { runs: [] };
  }

  const ids = targetEntityIds(message.target);
  if (domain === 'scene' && service === 'turn_on') {
    const hubIds = ids
      .map((id) => ruleOfEntity(projected, 'sceneByEntity', id))
      .filter((id): id is string => Boolean(id));
    if (hubIds.length === 0) return null;
    const answers: unknown[] = [];
    for (const id of hubIds) {
      const path = `/api/scenes/${encodeURIComponent(id)}/activate`;
      answers.push(await ctx.api(path, { method: 'POST', body: {} }));
    }
    await ctx.refresh();
    return { runs: runsOf(ctx, answers) };
  }

  if (domain === 'script') {
    const scriptName = service === 'turn_on' || service === 'toggle' ? '' : service;
    const targets = ids.length ? ids : scriptName ? [`script.${scriptName}`] : [];
    const hubIds = targets
      .map(
        (id) =>
          ruleOfEntity(projected, 'scriptByEntity', id) ??
          (projected.scriptsById.has(id) ? id : undefined),
      )
      .filter((id): id is string => Boolean(id));
    if (hubIds.length === 0) return null;
    const answers: unknown[] = [];
    for (const id of hubIds) {
      const path = `/api/scripts/${encodeURIComponent(id)}/execute`;
      answers.push(await ctx.api(path, { method: 'POST', body: {} }));
    }
    await ctx.refresh();
    return { runs: runsOf(ctx, answers) };
  }

  if (domain === 'automation') {
    const hubIds = ids
      .map((id) => ruleOfEntity(projected, 'automationByEntity', id))
      .filter((id): id is string => Boolean(id));
    if (hubIds.length === 0) return null;
    const answers: unknown[] = [];
    for (const id of hubIds) {
      const rule = projected.automationsById.get(id);
      if (!rule) continue;
      const migration = isRecord(rule.metadata?.migration) ? rule.metadata.migration : undefined;
      const nextEnabled = service === 'toggle' ? !rule.enabled : service === 'turn_on';
      if (
        migration?.source === 'home_assistant' &&
        (service === 'trigger' || (service !== 'turn_off' && nextEnabled))
      ) {
        throw new Error('automation_import_not_cut_over');
      }
      if (service === 'trigger') {
        const path = `/api/automations/${encodeURIComponent(id)}/trigger`;
        answers.push(await ctx.api(path, { method: 'POST', body: {} }));
      } else if (service === 'toggle' || service === 'turn_on' || service === 'turn_off') {
        if (ctx.isEmbedded?.() && hubIds.length !== 1) throw new Error('unsupported_automation');
        await enableRule(ctx, rule, nextEnabled, message.baseRevision);
      }
    }
    await ctx.refresh();
    return { runs: runsOf(ctx, answers) };
  }

  return null;
}
