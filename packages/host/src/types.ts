/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import type { ConnectionSecurity } from '@haus/core/protocol';
import type { HubSecurityMigration, HubSecurityState } from '@haus/core/hub';
import type { IconAppearance, ResolvedIconVariation } from '@haus/icons';

export interface BrandIconTileStyle {
  readonly appearance: IconAppearance;
  readonly variation: ResolvedIconVariation;
  readonly tintHex?: string;
  readonly size?: number;
}

export interface BrandIconTileResult {
  readonly dataUri: string | null;
  readonly rendered: boolean;
  readonly layout?: 'fill' | 'inset';
  readonly revision?: string;
}

/** The only native capability surface exposed to the renderer. OAuth credentials stay in main. */
export interface DiscoveredServer {
  requiresPin?: boolean;
  id: string;
  name: string;
  url: string;
  host: string;
  port: number;
  version?: string;
  kind?: 'haus-hub' | 'home-assistant';
  targetType?: 'home-network' | 'home' | 'standalone-hub' | 'home-assistant';
  homeId?: string;
  hubId?: string;
  hubCount?: number;
  onboarded?: boolean;
  memberUrls?: readonly string[];
  memberNames?: readonly string[];
}

/** A local, unauthenticated pairing hint. Pairing still requires the node key. */
export interface DiscoveredHausNvr {
  id: string;
  name: string;
  url: string;
  host: string;
  port: number;
}

export interface NativeSession {
  embedded?: boolean;
  url: string;
  name: string;
  kind?: 'haus-hub' | 'home-assistant';
  security?: ConnectionSecurity;
  securityState?: HubSecurityState;
  securityMigration?: HubSecurityMigration;
}

export type NativeEvent =
  | { type: 'camera-warm'; id: string }
  | {
      type: 'system-audio-default-changed';
      status: {
        readonly platform: string;
        readonly state: string;
        readonly coreAudioPresent: boolean;
        readonly isDefaultOutput: boolean;
        readonly defaultOutputUid?: string;
        readonly lastError?: string;
      };
    }
  | {
      type: 'helper-live';
      origin?: 'nvr';
      scope: string;
      online: boolean;
      haConnected?: boolean;
      revision?: string;
      topic?:
        | 'home'
        | 'cameras'
        | 'events'
        | 'devices'
        | 'scenes'
        | 'apps'
        | 'preferences'
        | 'pairing'
        | 'people'
        | 'media'
        | 'media-meters';
      sources?: { id: string; available: boolean; expiresAt: number }[];
      stateChanges?: Record<string, Record<string, unknown>>;
      registryChanged?: boolean;
    }
  | { type: 'window'; state: WindowChrome }
  | { type: 'appearance'; sidebarMaterial: SidebarMaterial }
  | { type: 'brand-icons-invalidated'; version: string }
  | {
      type: 'connection';
      status: 'connecting' | 'connected' | 'disconnected' | 'reconnecting';
      error?: string;
      security?: ConnectionSecurity;
      embedded?: boolean;
      securityState?: HubSecurityState;
      securityMigration?: HubSecurityMigration;
    }
  | {
      type: 'ha-event';
      event: {
        event_type: string;
        data: Record<string, unknown>;
        context?: { id?: string; parent_id?: string | null; user_id?: string | null };
      };
    };

export type SidebarMaterial =
  | 'liquid-glass'
  | 'vibrancy'
  | 'acrylic'
  | 'blur-my-shell'
  | 'kwin-blur'
  | 'hyprland-blur'
  | 'none';

export interface WindowChrome {
  platform: 'darwin' | 'win32' | 'linux' | 'other';
  controls: 'native-left' | 'native-right' | 'traffic-left' | 'custom-right';
  maximized: boolean;
  fullscreen: boolean;
  focused?: boolean;
  trafficLights?: TrafficLightArtwork;
}

export interface TrafficLightArtwork {
  identity: string;
  width: number;
  height: number;
  gap: number;
  images: Record<
    'light' | 'dark',
    Record<
      'close' | 'minimize' | 'zoom',
      Record<'active' | 'inactive' | 'hover' | 'pressed' | 'disabled', string>
    >
  >;
}
