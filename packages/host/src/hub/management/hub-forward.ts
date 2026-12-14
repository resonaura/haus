/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { handleHubMediaManagement } from '@haus/core/media';

type Api = (path: string, init?: { method?: string; body?: unknown }) => Promise<unknown>;
type Forwarded = { handled: false } | { handled: true; result: unknown };

const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * Management requests forwarded to Hub HTTP routes: media management, and cluster node edits
 * (media receiver rename) limited to the fields `PATCH /api/cluster/nodes/:id` accepts.
 */
export async function forwardHubManagement(
  method: unknown,
  path: unknown,
  data: unknown,
  api: Api,
): Promise<Forwarded> {
  if (typeof path !== 'string') return { handled: false };
  if (/^media(?:\/|$)/.test(path))
    return { handled: true, result: await handleHubMediaManagement(method, path, data, api) };
  const node = /^cluster\/nodes\/([A-Za-z0-9_.:-]{1,128})$/.exec(path);
  if (!node || method !== 'PATCH') return { handled: false };
  if (!record(data)) throw new Error('Invalid cluster node update.');
  const body = {
    ...(typeof data.name === 'string' ? { name: data.name } : {}),
    ...(typeof data.enabled === 'boolean' ? { enabled: data.enabled } : {}),
  };
  if (Object.keys(body).length === 0) throw new Error('Invalid cluster node update.');
  const target = `/api/cluster/nodes/${encodeURIComponent(node[1]!)}`;
  return { handled: true, result: await api(target, { method: 'PATCH', body }) };
}
