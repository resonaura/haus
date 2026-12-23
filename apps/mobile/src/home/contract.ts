/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { AssistHelper } from '@haus/client/assist';
import type { HomeController, HubApi } from '@haus/client/session';
import type { SurfaceHome } from '@haus/client/surface';
import type { WristPhoneHome } from '@haus/client/wrist';
import type { MobileCameras } from './cameras.js';

/** One open home, whichever kind of server it is on. */
export interface MobileHome {
  /** Which of the homes on this device it is. */
  readonly id?: string;
  readonly kind: 'haus-hub' | 'home-assistant';
  readonly home: HomeController;
  readonly url: string;
  readonly name: string;
  readonly embedded?: boolean;
  /** Shows what is remembered, then reads the home. */
  open(): Promise<void>;
  setActive(active: boolean): void;
  reconnect(): Promise<void>;
  close(): void;
  signOut(): Promise<void>;
  /** The hub's own API, for cameras and media. A direct Home Assistant has none. */
  readonly api?: HubApi;
  readonly cameras?: MobileCameras;
  /** Helps the hub with small work, when the person lets it. */
  readonly assist?: AssistHelper;
  /** What a watch of this phone needs to know about the home. */
  readonly wrist?: Omit<WristPhoneHome, 'home' | 'name'>;
  /** What widgets and notifications of this phone need to know about the home. */
  readonly surface?: Omit<SurfaceHome, 'home' | 'name'>;
}
