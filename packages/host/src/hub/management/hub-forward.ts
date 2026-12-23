/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { HubIntegrationFlowManager } from '../flows.js';
import { handleHubMqttExports } from './hub-requests.js';
import type { HubRulesBridge } from './hub-automations.js';
import { isRecord } from '../types.js';
import type { HubApps } from '../apps.js';
import type { HubCommissioningClient } from '../commissioning.js';
import type { HubHomeKitPublishing } from '../homekit-publishing.js';
import { handleHubHueDiagnostics } from './hub-hue-diagnostics.js';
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

export async function routeManagement(
  input: unknown,
  ctx: {
    embedded: boolean;
    api: Api;
    appClient: HubApps;
    homekitClient: HubHomeKitPublishing;
    commissioningClient: HubCommissioningClient;
    flows: HubIntegrationFlowManager;
    rules: HubRulesBridge;
  },
): Promise<unknown> {
  if (isRecord(input) && typeof input.path === 'string') {
    if (ctx.embedded && !input.path.startsWith('config/'))
      return ctx.api('/api/' + input.path, {
        method: typeof input.method === 'string' ? input.method : 'GET',
        body: input.data,
      });
    if (input.path === 'auth/pairing-requests') return ctx.api('/api/auth/pairing-requests');
    if (input.path === 'auth/pairing-requests/dismiss')
      return ctx.api('/api/auth/pairing-requests/dismiss', { method: 'POST', body: input.data });
    if (/^auth\/people(?:\/|$)/.test(input.path))
      return ctx.api('/api/' + input.path, {
        method: typeof input.method === 'string' ? input.method : 'GET',
        ...(input.data === undefined ? {} : { body: input.data }),
      });
    if (/^apps(?:\/|$)/.test(input.path)) return ctx.appClient.request(input);
    if (/^homekit(?:\/|$)/.test(input.path)) return ctx.homekitClient.request(input);
    const hueDiagnostics = await handleHubHueDiagnostics(input.method, input.path, (path) =>
      ctx.api(path),
    );
    if (hueDiagnostics.handled) return hueDiagnostics.result;
    const mqttExports = await handleHubMqttExports(input.method, input.path, input.data, (p, i) =>
      ctx.api(p, i),
    );
    if (mqttExports.handled) return mqttExports.result;
    if (/^commissioning(?:\/|$)/.test(input.path)) return ctx.commissioningClient.request(input);
    const hub = await forwardHubManagement(input.method, input.path, input.data, (p, i) =>
      ctx.api(p, i),
    );
    if (hub.handled) return hub.result;
    const ruleMgmt = await ctx.rules.management(input);
    if (ruleMgmt.handled) return ruleMgmt.result;
  }
  return ctx.flows.handleManagement(input);
}
