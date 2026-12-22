/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import {
  viewCapability,
  type CapabilityId,
  type CapabilityManifest,
  type CapabilityPresentation,
} from '@haus/core/capabilities';
import type { HomeRoute, SidebarGroup } from '@haus/ui/components';

/**
 * What a page is good for. One of these is enough to have something to do on it. A page that is
 * not here belongs to the app itself or to every hub, such as Home, Devices or Settings.
 */
const PAGE_NEEDS: Readonly<Partial<Record<HomeRoute, readonly CapabilityId[]>>> = {
  audio: ['media.playback.control', 'media.audio.route', 'media.intercom'],
  cameras: ['camera.live', 'camera.recording'],
  scenes: ['home.scenes', 'home.scripts'],
  automations: ['automation.execute'],
  rooms: ['home.rooms'],
  remotes: ['remote.ir.transmit', 'media.playback.control'],
  statistics: ['hub.history', 'hub.statistics'],
  integrations: [
    'integration.native',
    'integration.esphome',
    'integration.kitsune.lite',
    'integration.kitsune.wasm',
    'integration.kitsune.full',
    'integration.clientAssisted',
    'protocol.matter.controller',
    'protocol.homekit.ip',
    'protocol.mqtt.client',
  ],
  addons: ['integration.apps', 'integration.kitsune.full'],
};

/** From what works best to what does not. */
const BEST_FIRST: readonly CapabilityPresentation[] = [
  'local',
  'cluster',
  'client',
  'setup',
  'unavailable',
  'hidden',
];

/**
 * How a page stands with the hub that is connected. Without a manifest nothing is known: it is an
 * older hub or Home Assistant itself, and everything they can do has always been shown.
 */
export function pageStanding(
  manifest: CapabilityManifest | undefined,
  route: HomeRoute,
): CapabilityPresentation {
  const needs = PAGE_NEEDS[route];
  if (!manifest || !needs) return 'local';
  const standings = needs.map((id) => viewCapability(manifest, id).presentation);
  return BEST_FIRST.find((standing) => standings.includes(standing)) ?? 'hidden';
}

export interface Abilities {
  /** A page the hub can never serve is left out everywhere, also when a link asks for it. */
  readonly shows: (route: HomeRoute) => boolean;
  /** Keeps the groups that still have something in them. */
  readonly navigation: (groups: readonly SidebarGroup<HomeRoute>[]) => SidebarGroup<HomeRoute>[];
  /** Says why a page may be empty or old while the hub cannot serve it for now. */
  readonly notice: (route: HomeRoute) => string | undefined;
}

export function createAbilities(manifest: CapabilityManifest | undefined): Abilities {
  const shows = (route: HomeRoute) => pageStanding(manifest, route) !== 'hidden';
  return {
    shows,
    navigation: (groups) =>
      groups.flatMap((group) => {
        const items = group.items.filter((item) => shows(item.id));
        return items.length > 0 || group.items.length === 0 ? [{ ...group, items }] : [];
      }),
    notice: (route) =>
      pageStanding(manifest, route) === 'unavailable'
        ? 'This Hub cannot serve this page right now. What is shown may be out of date.'
        : undefined,
  };
}
