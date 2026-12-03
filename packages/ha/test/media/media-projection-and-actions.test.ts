/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { describe, expect, it } from 'vitest';
import { defaults } from '@haus/core/preferences';
import {
  buildMediaSessionAction,
  projectUniversalMediaFromSnapshot,
  resolveCameraTalkbackDestination,
} from '../../src/media/index.js';
import type { HassEntity, Snapshot } from '../../src/types.js';
import { resolveCapabilities } from '../../src/view/capabilities.js';
import { buildAction } from '../../src/view/controls/action.js';

function makeMediaEntity(features: number): HassEntity {
  return {
    entity_id: 'media_player.living_sonos',
    state: 'playing',
    last_changed: '2026-12-02T03:00:00Z',
    attributes: {
      friendly_name: 'Living Room Sonos',
      supported_features: features,
      volume_level: 0.55,
      is_volume_muted: false,
      media_title: 'Midnight City',
      media_artist: 'M83',
      media_duration: 243,
      media_position: 42,
      media_position_updated_at: '2026-12-02T03:00:00Z',
      sound_mode_list: ['Music', 'Night'],
      source_list: ['Line-In', 'AirPlay'],
    },
  };
}

describe('@haus/ha — MediaPlayer Capabilities, Actions & Universal Media Projection', () => {
  it('detects extended media_player capabilities and builds seek, stop, group, sound-mode, and announce actions', () => {
    const fullFeatures =
      1 | 2 | 4 | 8 | 16 | 32 | 512 | 2048 | 4096 | 16384 | 65536 | 524288 | 1048576;
    const entity = makeMediaEntity(fullFeatures);
    const services = {
      media_player: {
        volume_set: {},
        volume_mute: {},
        media_play_pause: {},
        media_seek: {},
        media_previous_track: {},
        media_next_track: {},
        play_media: {},
        media_stop: {},
        join: {},
        unjoin: {},
        select_sound_mode: {},
        select_source: {},
      },
    };

    const caps = new Set(resolveCapabilities(entity, services));
    expect(caps.has('media-seek')).toBe(true);
    expect(caps.has('media-stop')).toBe(true);
    expect(caps.has('play-media')).toBe(true);
    expect(caps.has('media-group')).toBe(true);
    expect(caps.has('media-announce')).toBe(true);
    expect(caps.has('sound-mode')).toBe(true);

    expect(buildAction(entity, 'media-seek', 95.5)).toEqual({
      domain: 'media_player',
      service: 'media_seek',
      target: { entity_id: 'media_player.living_sonos' },
      service_data: { seek_position: 95.5 },
    });

    expect(buildAction(entity, 'media-stop')).toEqual({
      domain: 'media_player',
      service: 'media_stop',
      target: { entity_id: 'media_player.living_sonos' },
    });

    expect(buildAction(entity, 'media-join', ['media_player.kitchen_sonos'])).toEqual({
      domain: 'media_player',
      service: 'join',
      target: { entity_id: 'media_player.living_sonos' },
      service_data: { group_members: ['media_player.kitchen_sonos'] },
    });

    expect(buildAction(entity, 'media-unjoin')).toEqual({
      domain: 'media_player',
      service: 'unjoin',
      target: { entity_id: 'media_player.living_sonos' },
    });

    expect(
      buildAction(entity, 'media-announce', {
        contentId: 'http://192.168.5.10:8123/local/dinner.mp3',
        contentType: 'audio/mpeg',
      }),
    ).toEqual({
      domain: 'media_player',
      service: 'play_media',
      target: { entity_id: 'media_player.living_sonos' },
      service_data: {
        media_content_id: 'http://192.168.5.10:8123/local/dinner.mp3',
        media_content_type: 'audio/mpeg',
        announce: true,
      },
    });
  });

  it('projects Snapshot + Preferences into PhysicalMediaDevices, NowPlaying, Intercom endpoints, and Talkback options', () => {
    const fullFeatures = 1 | 2 | 4 | 8 | 16 | 32 | 4096 | 524288;
    const snapshot: Snapshot = {
      states: [
        makeMediaEntity(fullFeatures),
        {
          entity_id: 'camera.porch',
          state: 'streaming',
          last_changed: '2026-12-02T03:00:00Z',
          attributes: { friendly_name: 'Porch Camera' },
        },
      ],
      areas: [{ area_id: 'living', name: 'Living Room' }],
      devices: [
        {
          id: 'dev-sonos',
          name: 'Living Room Sonos',
          area_id: 'living',
          manufacturer: 'Sonos',
          model: 'Era 300',
        },
      ],
      entities: [
        {
          entity_id: 'media_player.living_sonos',
          device_id: 'dev-sonos',
          area_id: 'living',
          platform: 'sonos',
        },
        {
          entity_id: 'camera.porch',
          area_id: 'living',
          platform: 'generic',
        },
      ],
      services: {},
      config: { location_name: 'Narnia' },
      user: { name: 'Admin', is_admin: true },
    };

    const projection = projectUniversalMediaFromSnapshot(snapshot, defaults, {
      hubId: 'hub-narnia',
      hubName: 'Narnia Hub',
    });

    expect(projection.devices.length).toBeGreaterThanOrEqual(3); // Sonos + Porch Camera + Narnia Hub
    expect(projection.nowPlayingSessions).toHaveLength(1);
    expect(projection.nowPlayingSessions[0]!.title).toBe('Midnight City');
    expect(
      projection.intercomEndpoints.some((e) => e.kind === 'hub' && e.name === 'Narnia Hub'),
    ).toBe(true);
    expect(projection.intercomEndpoints.some((e) => e.kind === 'camera')).toBe(true);
    expect(projection.talkbackHubOptions[0]?.label).toBe('Narnia Hub');

    const pauseAction = buildMediaSessionAction(
      snapshot,
      projection.nowPlayingSessions[0]!,
      'play-pause',
    );
    expect(pauseAction?.service).toBe('media_play_pause');

    const tbDefault = resolveCameraTalkbackDestination('camera.porch', defaults);
    expect(tbDefault.mode).toBe('camera-native');
    expect(tbDefault.cameraMicAuthorized).toBe(false);

    // Turned-off / standby / idle / unavailable players with stale media_title must NEVER appear in Now Playing
    for (const offState of ['off', 'standby', 'idle', 'unavailable'] as const) {
      const staleOffSnapshot: Snapshot = {
        ...snapshot,
        states: [
          {
            ...snapshot.states[0]!,
            state: offState,
          },
        ],
      };
      const offProjection = projectUniversalMediaFromSnapshot(staleOffSnapshot, defaults);
      expect(offProjection.nowPlayingSessions).toHaveLength(0);
    }
  });
});
