/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import type { HassEntity, Snapshot } from './types.js';
import { lightProfile } from '../light-profile.js';

export function entityDomain(entity: HassEntity | string): string {
  return (typeof entity === 'string' ? entity : entity.entity_id).split('.')[0] ?? '';
}

/** Flags mirror HA's per-domain feature enums; service availability alone is not device support. */
export function resolveCapabilities(entity: HassEntity, services: Snapshot['services']): string[] {
  const domain = entityDomain(entity);
  const attrs = entity.attributes;
  const features = Number(attrs.supported_features ?? 0);
  const hasFeature = (flag: number) => (features & flag) === flag;
  const hasService = (service: string) => Boolean(services[domain]?.[service]);
  const add: string[] = [];
  const when = (enabled: boolean, capability: string) => {
    if (enabled) add.push(capability);
  };

  if (['light', 'switch', 'fan', 'input_boolean', 'humidifier', 'automation'].includes(domain)) {
    when(hasService('turn_on') && hasService('turn_off'), 'toggle');
  }
  if (domain === 'light') {
    const profile = lightProfile(entity);
    when(profile.brightness && hasService('turn_on'), 'brightness');
    when(profile.color && hasService('turn_on'), 'color');
    when(profile.temperature && hasService('turn_on'), 'temperature');
    when(profile.temperature && hasService('turn_on'), 'adaptive-lighting');
    when(profile.effect && hasService('turn_on'), 'effect');
  }
  if (domain === 'climate') {
    when((hasFeature(1) || hasFeature(2)) && hasService('set_temperature'), 'climate-temperature');
    when(
      Array.isArray(attrs.hvac_modes) && attrs.hvac_modes.length > 0 && hasService('set_hvac_mode'),
      'hvac-mode',
    );
  }
  if (domain === 'water_heater' && attrs.read_only !== true) {
    when(hasFeature(1) && hasService('set_temperature'), 'water-temperature');
    when(
      hasFeature(2) &&
        hasService('set_operation_mode') &&
        Array.isArray(attrs.operation_list) &&
        attrs.operation_list.length > 0,
      'heater-mode',
    );
  }
  if (domain === 'cover' || domain === 'valve') {
    when(hasFeature(1) && hasService(`open_${domain}`), 'open');
    when(hasFeature(2) && hasService(`close_${domain}`), 'close');
    when(hasFeature(4) && hasService(`set_${domain}_position`), 'position');
    when(hasFeature(8) && hasService(`stop_${domain}`), 'stop');
  }
  if (domain === 'media_player') {
    when(hasFeature(4) && hasService('volume_set'), 'volume');
    when(hasFeature(8) && hasService('volume_mute'), 'media-mute');
    when((hasFeature(1) || hasFeature(16384)) && hasService('media_play_pause'), 'play-pause');
    when(hasFeature(2) && hasService('media_seek'), 'media-seek');
    when(hasFeature(16) && hasService('media_previous_track'), 'media-previous');
    when(hasFeature(32) && hasService('media_next_track'), 'media-next');
    when(hasFeature(512) && hasService('play_media'), 'play-media');
    when(hasFeature(4096) && hasService('media_stop'), 'media-stop');
    when(hasFeature(524288) && hasService('join') && hasService('unjoin'), 'media-group');
    when(hasFeature(1048576) && hasService('play_media'), 'media-announce');
    when(
      hasFeature(65536) &&
        hasService('select_sound_mode') &&
        Array.isArray(attrs.sound_mode_list) &&
        attrs.sound_mode_list.length > 0,
      'sound-mode',
    );
    when(
      hasFeature(2048) &&
        hasService('select_source') &&
        Array.isArray(attrs.source_list) &&
        attrs.source_list.length > 0,
      'media-source',
    );
    when(
      hasFeature(128) && hasFeature(256) && hasService('turn_on') && hasService('turn_off'),
      'toggle',
    );
  }
  if (domain === 'lock') {
    when(hasService('lock'), 'lock');
    when(hasService('unlock'), 'unlock');
  }
  if (domain === 'scene') when(hasService('turn_on'), 'run');
  if (domain === 'script') when(hasService('turn_on'), 'run');
  if (domain === 'fan') when(hasFeature(1) && hasService('set_percentage'), 'percentage');
  if (['select', 'input_select'].includes(domain))
    when(hasService('select_option') && Array.isArray(attrs.options), 'select');
  if (['number', 'input_number'].includes(domain)) when(hasService('set_value'), 'value');
  if (['button', 'input_button'].includes(domain)) when(hasService('press'), 'press');
  if (domain === 'update') {
    when(hasFeature(1) && hasService('install'), 'install');
    when(hasFeature(2), 'specific-version');
    when(hasFeature(4), 'progress');
    when(hasFeature(8), 'backup');
    when(hasFeature(16), 'release-notes');
    when(hasService('skip'), 'skip');
    when(hasService('clear_skipped'), 'clear-skipped');
  }
  if (domain === 'camera') {
    when(hasFeature(2), 'live');
    // No generic HA camera flag establishes duplex audio. A camera adapter must confirm it.
    when(attrs.haus_talk_confirmed === true && typeof attrs.haus_talk_service === 'string', 'talk');
  }
  return add;
}
