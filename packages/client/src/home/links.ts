/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { WORKSPACE_ROUTE_LABELS, type HomeRoute } from '@haus/ui/components';

const PLACE = /^(room|category):[A-Za-z0-9_.:-]{1,128}$/;

const isRoute = (value: string): value is HomeRoute =>
  PLACE.test(value) || (value !== 'menu' && Object.hasOwn(WORKSPACE_ROUTE_LABELS, value));

/**
 * The page a link asks for. Links come from outside, so anything but a known page is no page: a
 * link opens a place, it never runs a command.
 */
export function parseHomeLink(link: string): HomeRoute | undefined {
  const [, path = ''] = /^(?:[a-z][a-z0-9+.-]*:\/\/|#)?\/*([^?#]*)/i.exec(link) ?? [];
  const parts = path.split('/').filter(Boolean);
  if (parts.length === 0 || parts.length > 2) return undefined;
  try {
    const value = parts.map(decodeURIComponent).join(':');
    return isRoute(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

/** The address of a page inside the app, such as `/room/kitchen`. */
export function formatHomeLink(route: HomeRoute): string {
  const [place = '', ...rest] = route.split(':');
  return rest.length ? `/${place}/${encodeURIComponent(rest.join(':'))}` : `/${place}`;
}
