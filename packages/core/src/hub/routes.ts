/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/**
 * Hub HTTP routes that shared clients (host, web, mobile, desktop) call. One table so client
 * paths cannot drift from the Hub: `apps/hub/test/api/routes.test.ts` asserts every entry is
 * registered on the composed Hub. Media routes live in `MEDIA_API_PATHS` (`@haus/core/media`).
 */
export type HubRouteMethod = 'GET' | 'POST' | 'PATCH' | 'DELETE';

export interface HubRoute {
  readonly method: HubRouteMethod;
  /** Fastify-style template; `:name` segments are filled by `hubRoutePath`. */
  readonly path: string;
}

export const HUB_ROUTES = {
  identity: { method: 'GET', path: '/api/auth/identity' },
  capabilities: { method: 'GET', path: '/api/capabilities' },
  status: { method: 'GET', path: '/api/status' },
  availability: { method: 'GET', path: '/api/availability' },
  preferences: { method: 'GET', path: '/api/preferences' },
  preferencesPatch: { method: 'PATCH', path: '/api/preferences' },
  sceneActivate: { method: 'POST', path: '/api/scenes/:id/activate' },
  deviceCommand: { method: 'POST', path: '/api/devices/:id/command' },
  clusterNodeUpdate: { method: 'PATCH', path: '/api/cluster/nodes/:id' },
  cameraOperating: { method: 'POST', path: '/api/cameras/:id/operating' },
  cameraSpotlight: { method: 'POST', path: '/api/cameras/:id/spotlight' },
  credentialsSystemNetwork: {
    method: 'GET',
    path: '/api/commissioning/credentials/system-network',
  },
  credentialsWifi: { method: 'GET', path: '/api/commissioning/credentials/wifi' },
  credentialsWifiDelete: { method: 'DELETE', path: '/api/commissioning/credentials/wifi/:ssid' },
  credentialsThread: { method: 'GET', path: '/api/commissioning/credentials/thread' },
  credentialsThreadResolve: {
    method: 'POST',
    path: '/api/commissioning/credentials/thread/resolve',
  },
  assist: { method: 'GET', path: '/api/assist' },
  assistAllow: { method: 'PATCH', path: '/api/assist' },
  assistOffer: { method: 'POST', path: '/api/assist/offer' },
  assistStop: { method: 'DELETE', path: '/api/assist/offer' },
  assistRemove: { method: 'DELETE', path: '/api/assist/helpers/:clientId' },
  assistClaim: { method: 'POST', path: '/api/assist/jobs/claim' },
  assistRenew: { method: 'POST', path: '/api/assist/jobs/:jobId/renew' },
  assistRelease: { method: 'POST', path: '/api/assist/jobs/:jobId/release' },
  assistOutput: { method: 'POST', path: '/api/assist/jobs/:jobId/output' },
  wrist: { method: 'GET', path: '/api/wrist' },
  wristOrder: { method: 'POST', path: '/api/wrist/orders' },
  wristAbout: { method: 'GET', path: '/api/wrist/orders/:id' },
} as const satisfies Record<string, HubRoute>;

export type HubRouteName = keyof typeof HUB_ROUTES;

/** Fill a route template; every `:name` must be supplied and is URI-encoded. */
export function hubRoutePath(
  name: HubRouteName,
  params: Readonly<Record<string, string>> = {},
): string {
  return HUB_ROUTES[name].path.replace(/:([A-Za-z]+)/g, (_match, key: string) => {
    const value = params[key];
    if (value === undefined || value === '') throw new Error(`missing route parameter ${key}`);
    return encodeURIComponent(value);
  });
}
