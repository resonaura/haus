/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { WristPicture } from '@haus/core/wrist';
import type { HomeRoute } from '@haus/ui/components';
import { formatHomeLink } from '../home/links/address.js';
import {
  SURFACE_LIMITS,
  SURFACE_SCHEMA,
  type SurfaceNews,
  type SurfaceNote,
  type SurfaceShortcut,
} from './contract.js';

const linkTo = (route: HomeRoute): string => `haus:/${formatHomeLink(route)}`;

/** The room that a device is shown in, or the first page. */
function placeOf(glance: WristPicture, tile: string): string {
  if (glance.scenes.includes(tile)) return linkTo('scenes');
  const room = glance.rooms.find(({ tiles }) => tiles.includes(tile));
  return linkTo(room ? `room:${room.id}` : 'home');
}

/** The widgets of a home. It is made of the picture for watches, so both show the same. */
export function surfaceNews(glance: WristPicture, at: number): SurfaceNews {
  const tiles = new Map(glance.tiles.map((tile) => [tile.id, tile]));
  return {
    schema: SURFACE_SCHEMA,
    name: glance.name,
    at,
    lightsOn: glance.lightsOn,
    alerts: glance.alerts.length,
    tiles: [...new Set([...glance.favorites, ...glance.scenes])]
      .flatMap((id) => tiles.get(id) ?? [])
      .slice(0, SURFACE_LIMITS.tiles)
      .map(({ id, name, text, icon, on, live }) => ({
        id,
        name,
        text,
        icon,
        on,
        live,
        link: placeOf(glance, id),
      })),
  };
}

/** The shortcuts of the icon: scenes, and the rooms that come first in this home. */
export function surfaceShortcuts(glance: WristPicture): readonly SurfaceShortcut[] {
  const scenes: readonly SurfaceShortcut[] = glance.scenes.length
    ? [{ id: 'scenes', title: 'Scenes', icon: 'scene', link: linkTo('scenes') }]
    : [];
  const rooms = glance.rooms.map(({ id, name }): SurfaceShortcut => ({
    id: `room:${id}`,
    title: name,
    icon: 'room',
    link: linkTo(`room:${id}`),
  }));
  return [...scenes, ...rooms].slice(0, SURFACE_LIMITS.shortcuts);
}

/** What is worth a notification now. */
export function surfaceNotes(glance: WristPicture): readonly SurfaceNote[] {
  return glance.alerts.flatMap(({ id, title, text, critical }) =>
    critical ? [{ id, title, text, link: linkTo('attention') }] : [],
  );
}
