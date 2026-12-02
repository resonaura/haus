/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/** Semantic button accents; clients map them onto the shared UI palette. */
export const REMOTE_TONES = ['default', 'danger', 'warning', 'success'] as const;
export type RemoteTone = (typeof REMOTE_TONES)[number];

/** Visual silhouette of a standalone remote button. */
export const REMOTE_BUTTON_SHAPES = [
  'circle',
  'squircle',
  'square',
  'arch',
  'cup',
  'leaf',
] as const;
export type RemoteButtonShape = (typeof REMOTE_BUTTON_SHAPES)[number];

/** Pad directions of a ring control, in clockwise reading order. */
export const RING_DIRECTIONS = ['up', 'right', 'down', 'left', 'center'] as const;
export type RingDirection = (typeof RING_DIRECTIONS)[number];

export type RemoteBindingKind = 'scene' | 'automation';

/** A Haus scene or automation executed when a key fires. */
export interface RemoteBinding {
  readonly kind: RemoteBindingKind;
  readonly entityId: string;
}

/** Everything that can be customised on one pressable key. */
export interface RemoteKey {
  readonly label?: string;
  /** Kebab-case Lucide icon name. */
  readonly icon?: string;
  readonly tone: RemoteTone;
  /**
   * Canonical IR codes (`protocol:address:command`) that trigger this key. Several are allowed
   * because a remote's first press and its held/repeat frames can differ.
   */
  readonly signals?: readonly string[];
  readonly binding?: RemoteBinding;
}

interface RemoteItemBase {
  readonly id: string;
  /** Zero-based grid cell of the item's top-left corner. */
  readonly col: number;
  readonly row: number;
}

export interface RemoteButtonItem extends RemoteItemBase {
  readonly type: 'button';
  readonly colSpan: number;
  readonly rowSpan: number;
  readonly shape?: RemoteButtonShape;
  readonly key: RemoteKey;
}

/** A circular navigation pad occupying a `size × size` block of cells. */
export interface RemoteRingItem extends RemoteItemBase {
  readonly type: 'ring';
  readonly size: number;
  readonly keys: Readonly<Record<RingDirection, RemoteKey>>;
}

export type RemoteItem = RemoteButtonItem | RemoteRingItem;

export interface RemoteLayout {
  readonly id: string;
  readonly name: string;
  /** Kebab-case Lucide icon name shown in navigation. */
  readonly icon?: string;
  readonly columns: number;
  readonly rows: number;
  readonly items: readonly RemoteItem[];
  /** HA device id of the IR receiver this remote listens to; any receiver when unset. */
  readonly deviceId?: string;
  /**
   * Run bound scenes/automations when the physical remote's button arrives. Executed by an open
   * desktop client, so it is opt-in: enable it on one client to avoid duplicate runs.
   */
  readonly listen?: boolean;
}

/** Address of one key inside a layout: ring keys also carry their direction. */
export interface RemoteKeyRef {
  readonly itemId: string;
  readonly direction?: RingDirection;
}

export const REMOTE_LIMITS = {
  minColumns: 1,
  maxColumns: 8,
  minRows: 1,
  maxRows: 12,
  maxItems: 64,
  maxSpan: 4,
  minRing: 3,
  maxRing: 5,
  maxLabel: 24,
  maxName: 48,
  maxIcon: 64,
  maxSignals: 6,
} as const;

export const DEFAULT_REMOTE_KEY: RemoteKey = { tone: 'default' };
