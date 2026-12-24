/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useCallback, useEffect, useRef, useState } from 'react';
import { COMPACT_NAVIGATION, type HomeRoute } from '@haus/ui/components';

/** Below this width there is no room for a sidebar next to the page. */
export const COMPACT_WIDTH_PX = 760;

const HISTORY_LIMIT = 32;

/** The list of everything is a page only while there is no sidebar that shows it. */
export function routeForWidth(route: HomeRoute, width: number): HomeRoute {
  return route === 'menu' && width > COMPACT_WIDTH_PX ? 'home' : route;
}

export interface RouteTrail {
  readonly route: HomeRoute;
  /** Pages to go back through, the latest last. */
  readonly past: readonly HomeRoute[];
}

/** Moves on to a page. Opening the page that is already open leaves no extra step back. */
export function visitRoute(trail: RouteTrail, next: HomeRoute): RouteTrail {
  if (next === trail.route) return trail;
  return { route: next, past: [...trail.past, trail.route].slice(-HISTORY_LIMIT) };
}

/** Jumps to a main place, from which there is nothing to go back to but Home. */
export function openRoot(next: HomeRoute): RouteTrail {
  return { route: next, past: next === 'home' ? [] : ['home'] };
}

/** A page the bottom bar leads to straight away. It needs no way back on the screen. */
export function isCompactRoot(route: HomeRoute): boolean {
  return COMPACT_NAVIGATION.some((item) => item.id === route);
}

/**
 * Whether the page shows a way back. A wide window has the sidebar and the system's own Back, unless
 * the platform says that not everybody there has one.
 */
export function showsBack(at: {
  readonly route: HomeRoute;
  readonly compact: boolean;
  readonly canGoBack: boolean;
  /** The sidebar shows the pages of a server, with a way back of its own in a wide window. */
  readonly nested: boolean;
  readonly backButton?: boolean;
}): boolean {
  if (at.nested) return at.compact;
  return at.canGoBack && !isCompactRoot(at.route) && (at.compact || at.backButton === true);
}

/** One step back, or nothing when this is where the person came in. */
export function leaveRoute(trail: RouteTrail): RouteTrail | undefined {
  const route = trail.past.at(-1);
  return route === undefined ? undefined : { route, past: trail.past.slice(0, -1) };
}

export interface RouteNavigation {
  readonly route: HomeRoute;
  readonly canGoBack: boolean;
  readonly visit: (route: HomeRoute) => void;
  readonly openRoot: (route: HomeRoute) => void;
  /** Goes back and says whether there was anywhere to go. */
  readonly back: () => boolean;
}

export function useRouteNavigation(
  initial: HomeRoute,
  onChange: ((route: HomeRoute) => void) | undefined,
): RouteNavigation {
  const [trail, setTrail] = useState<RouteTrail>({ route: initial, past: [] });
  const latest = useRef(trail);
  const report = useRef(onChange);
  report.current = onChange;
  const apply = useCallback((next: RouteTrail) => {
    const moved = next.route !== latest.current.route;
    latest.current = next;
    setTrail(next);
    if (moved) report.current?.(next.route);
  }, []);
  return {
    route: trail.route,
    canGoBack: trail.past.length > 0,
    visit: useCallback((route) => apply(visitRoute(latest.current, route)), [apply]),
    openRoot: useCallback((route) => apply(openRoot(route)), [apply]),
    back: useCallback(() => {
      const next = leaveRoute(latest.current);
      if (next) apply(next);
      return next !== undefined;
    }, [apply]),
  };
}

/**
 * Follows the platform's Back: a system button, gesture or remote key. The listener answers whether
 * it did anything; when it did not, the platform does what it does at the root of an app.
 */
export function usePlatformBack(
  subscribe: ((listener: () => boolean) => () => void) | undefined,
  back: () => boolean,
): void {
  const latest = useRef(back);
  latest.current = back;
  useEffect(() => subscribe?.(() => latest.current()), [subscribe]);
}

/** Goes where the platform asks, and to the device it is about, once for every new request. */
export function useRequested(
  {
    requestedRoute,
    requestedDevice,
  }: { readonly requestedRoute?: HomeRoute; readonly requestedDevice?: string },
  route: HomeRoute,
  go: (route: HomeRoute) => void,
  open: (device: string) => void,
): void {
  const latest = useRef({ route, open });
  latest.current = { route, open };
  useEffect(() => {
    if (requestedRoute && requestedRoute !== latest.current.route) go(requestedRoute);
  }, [requestedRoute, go]);
  // After the page, because a new page closes what was open on the last one.
  useEffect(() => {
    if (requestedDevice) latest.current.open(requestedDevice);
  }, [requestedDevice]);
}

/** The search over the whole home. Closing it forgets what was typed. */
export function useSearch() {
  const [search, setSearch] = useState(false);
  const [query, setQuery] = useState('');
  return {
    search,
    query,
    setQuery,
    openSearch: useCallback(() => setSearch(true), []),
    toggleSearch: useCallback(() => setSearch((open) => !open), []),
    closeSearch: useCallback(() => {
      setSearch(false);
      setQuery('');
    }, []),
  };
}
