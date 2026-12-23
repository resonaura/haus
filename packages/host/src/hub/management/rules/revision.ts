/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { withEmbeddedConfigRevision } from '@haus/core/hub';
import { isConfigConflict } from '@haus/core/transport';
import type { HubAutomationRecord, HubAutomationsContext } from '../hub-rules-projection.js';

type Write = { readonly method: string; readonly body?: unknown };

/**
 * A hub in firmware has one revision for its whole configuration and refuses a change without it.
 * The full hub has one for every rule, and hubs before it have none and take any change.
 */
function conditional(ctx: HubAutomationsContext, path: string, base: unknown): string {
  if (ctx.isEmbedded?.()) return withEmbeddedConfigRevision(path, base);
  return typeof base === 'string' && base ? `${path}?ifRevision=${encodeURIComponent(base)}` : path;
}

/** Writes a rule. A refused change means that this side is behind, so it reads the home again. */
export async function writeRule(
  ctx: HubAutomationsContext,
  path: string,
  init: Write,
  base: unknown,
): Promise<unknown> {
  try {
    return await ctx.api(conditional(ctx, path, base), init);
  } catch (error) {
    if (isConfigConflict(error)) await ctx.refresh().catch(() => undefined);
    throw error;
  }
}

/**
 * Turns an automation on or off. The hub takes only a whole rule, and the copy here can be older
 * than an edit by somebody else: then the switch goes to the rule as it is now, once. A rule that
 * was removed meanwhile stays removed.
 */
export async function enableRule(
  ctx: HubAutomationsContext,
  rule: HubAutomationRecord,
  enabled: boolean,
  base: unknown,
): Promise<void> {
  const put = ({ revision, ...content }: HubAutomationRecord) =>
    writeRule(
      ctx,
      '/api/automations',
      { method: 'POST', body: { ...content, enabled } },
      revision ?? base,
    );
  try {
    await put(rule);
  } catch (error) {
    if (ctx.isEmbedded?.() || !isConfigConflict(error)) throw error;
    const now = ctx.getProjected().automationsById.get(rule.id);
    if (!now) throw new Error('automation_not_found', { cause: error });
    await put(now);
  }
}
