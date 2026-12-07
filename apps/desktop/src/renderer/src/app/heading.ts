/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { titleCase } from '@haus/ha/view/presentation';

/** The main heading and contextual Touch Bar share the same route label. */
export function routeHeading(
  route: { kind: string; id?: string },
  room: string | undefined,
  categories: readonly { id: string; name: string }[],
) {
  if (route.kind === 'home') return 'Welcome home.';
  if (route.kind === 'audio') return 'Audio & Intercom';
  if (route.kind === 'room') return room ?? 'Room';
  if (route.kind === 'category')
    return categories.find((c) => c.id === route.id)?.name ?? titleCase(route.id ?? '');
  if (route.kind === 'addons') return 'Apps';
  if (route.kind === 'nvr' || route.kind === 'servers') return 'Servers';
  return titleCase(route.kind);
}
