/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import type { HaClientPort as HausNative } from '../client.js';
import type { Snapshot } from '../types.js';
import { lightColor } from '../light-color.js';
import { scenePresentation } from '../view/scene-presentation.js';

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

const record = (value: unknown): Record<string, unknown> => (isRecord(value) ? value : {});
const records = (value: unknown): Array<Record<string, unknown>> =>
  Array.isArray(value) ? value.filter(isRecord) : [];
const normalized = (value: unknown) =>
  String(value ?? '')
    .trim()
    .toLocaleLowerCase();

function hueColor(value: unknown): string | undefined {
  const action = record(value);
  const xy = record(record(action.color).xy);
  const mirek = record(action.color_temperature).mirek;
  const attributes =
    typeof xy.x === 'number' &&
    Number.isFinite(xy.x) &&
    typeof xy.y === 'number' &&
    Number.isFinite(xy.y)
      ? { xy_color: [xy.x, xy.y] }
      : typeof mirek === 'number' && mirek > 0
        ? { color_temp: mirek }
        : undefined;
  return attributes
    ? lightColor({ entity_id: 'light.hue_preview', state: 'on', attributes, last_changed: '' })
    : undefined;
}

/** Retain only scene artwork; bridge diagnostics never enter persistent preferences. */
export function hueSceneArtwork(
  snapshot: Snapshot,
  configEntryId: string,
  diagnostics: unknown,
): NonNullable<Snapshot['sceneArtwork']> {
  const resources = records(record(record(diagnostics).data).full_state);
  const groups = new Map<string, string>();
  for (const resource of resources) {
    const id = resource.id;
    const name = record(resource.metadata).name;
    if (
      (resource.type === 'room' || resource.type === 'zone') &&
      typeof id === 'string' &&
      typeof name === 'string'
    ) {
      groups.set(id, name);
    }
  }
  const areas = new Map(snapshot.areas.map((area) => [area.area_id, area.name]));
  const scenes = resources.filter((resource) => resource.type === 'scene');
  const result: NonNullable<Snapshot['sceneArtwork']> = {};
  for (const state of snapshot.states) {
    if (!state.entity_id.startsWith('scene.')) continue;
    const entry = snapshot.entities.find((entity) => entity.entity_id === state.entity_id);
    const entryConfigId =
      typeof entry?.config_entry_id === 'string' ? entry.config_entry_id : undefined;
    const isHueEntry =
      entry?.platform === 'hue' ||
      entryConfigId === configEntryId ||
      Boolean(entryConfigId?.endsWith(`:${configEntryId}`));
    if (
      !isHueEntry ||
      (entryConfigId &&
        entryConfigId !== configEntryId &&
        !entryConfigId.endsWith(`:${configEntryId}`))
    )
      continue;
    const device = snapshot.devices.find((item) => item.id === entry?.device_id);
    const groupIds = Array.isArray(device?.identifiers)
      ? device.identifiers.flatMap((identifier) =>
          Array.isArray(identifier) && typeof identifier[1] === 'string' ? [identifier[1]] : [],
        )
      : [];
    const areaId = entry?.area_id ?? device?.area_id ?? undefined;
    const groupName =
      typeof state.attributes.group_name === 'string'
        ? state.attributes.group_name
        : ((areaId ? areas.get(areaId) : undefined) ?? device?.name ?? undefined);
    const name =
      typeof state.attributes.name === 'string'
        ? state.attributes.name
        : scenePresentation(state, groupName).title;
    const rawUniqueId = entry?.unique_id ?? '';
    const strippedUniqueId = rawUniqueId.replace(/^ep_/, '').replace(/:scene$/, '');
    const exact = scenes.filter(
      (scene) =>
        typeof scene.id === 'string' && (scene.id === rawUniqueId || scene.id === strippedUniqueId),
    );
    const byGroup = exact.length
      ? exact
      : scenes.filter((scene) => {
          if (normalized(record(scene.metadata).name) !== normalized(name)) return false;
          const groupId = record(scene.group).rid;
          if (typeof groupId !== 'string') return false;
          if (groupIds.includes(groupId)) return true;
          const bridgeGroupName = groups.get(groupId);
          if (
            groupName &&
            bridgeGroupName &&
            normalized(bridgeGroupName) === normalized(groupName)
          ) {
            return true;
          }
          if (bridgeGroupName) {
            const groupSlug = normalized(bridgeGroupName).replace(/[^a-z0-9]+/g, '_');
            if (groupSlug && state.entity_id.includes(groupSlug)) return true;
          }
          return false;
        });
    const candidates = exact.length ? exact : byGroup;
    // Redacted resource IDs can still be matched by the group and scene name.
    // A duplicate name without a unique group match is deliberately left unresolved.
    if (candidates.length !== 1) continue;
    const scene = candidates[0]!;
    const actions = records(scene.actions).map((entry) => record(entry.action));
    const litActions = actions.filter((action) => record(action.on).on !== false);
    const palette = record(scene.palette);
    const paletteColors = [...records(palette.color), ...records(palette.color_temperature)]
      .map(hueColor)
      .filter((color): color is string => Boolean(color));
    const colors = [
      ...new Set(
        paletteColors.length
          ? paletteColors
          : litActions.map(hueColor).filter((color): color is string => Boolean(color)),
      ),
    ].slice(0, 5);
    const dark = actions.length
      ? actions.every((action) => {
          const brightness = record(action.dimming).brightness;
          return (
            record(action.on).on === false || (typeof brightness === 'number' && brightness <= 4.7)
          );
        })
      : undefined;
    if (colors.length || dark !== undefined) result[state.entity_id] = { colors, dark };
  }
  return result;
}

export async function loadHueSceneArtwork(
  snapshot: Snapshot,
  api: Pick<HausNative, 'request' | 'management'>,
): Promise<NonNullable<Snapshot['sceneArtwork']>> {
  if (
    !snapshot.user.is_admin ||
    !snapshot.entities.some(
      (entry) => entry.platform === 'hue' && entry.entity_id.startsWith('scene.'),
    )
  )
    return {};
  const entries = await api.request<
    Array<{ entry_id: string; domain: string; disabled_by?: string }>
  >({ type: 'config_entries/get' });
  const result: NonNullable<Snapshot['sceneArtwork']> = {};
  for (const entry of entries.filter((entry) => entry.domain === 'hue' && !entry.disabled_by)) {
    try {
      const diagnostics = await api.management({
        method: 'GET',
        path: `diagnostics/config_entry/${encodeURIComponent(entry.entry_id)}`,
      });
      Object.assign(result, hueSceneArtwork(snapshot, entry.entry_id, diagnostics));
    } catch {
      // The Home Assistant account may not have access to diagnostics.
    }
  }
  return result;
}
