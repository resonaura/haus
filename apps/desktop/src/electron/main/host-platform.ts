/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import {
  clipboard,
  dialog,
  Menu,
  shell,
  TouchBar,
  type BrowserWindow,
  type MenuItemConstructorOptions,
} from 'electron';
import type { NativeContextMenuOption } from '@haus/client/home';
import type { HostMediaManagementPort } from '@haus/core/media';
import { DEFAULT_HAPTICS } from '@haus/haptics';
import { openDesktopHaptics, type DesktopHaptics } from '@haus/haptics/desktop';
import {
  createDesktopSystemAudioLifecycle,
  startDesktopSystemAudioCoordinator,
} from '@haus/media/system-audio';
import { parseTouchBarModel, type TouchBarSnapshot } from '@haus/touchbar';
import type {
  PickedTextFile,
  PickTextFileOptions,
  SystemDriverUiStatus,
} from '@haus/ui/components';
import type { HapticEffect, HapticPreferences, HapticState } from '@haus/ui/controls';
import type { ElectronSystemAudioEvent } from '../shared/electron-bridge.js';

const MAX_PICKED_TEXT_FALLBACK_BYTES = 1024 * 1024;

export function isSafeExternalUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export async function openSafeExternalUrl(raw: string): Promise<void> {
  if (!isSafeExternalUrl(raw))
    throw new Error('Only http and https links can be opened externally.');
  await shell.openExternal(raw);
}

/**
 * Whether the window may load `target`: packaged `file:` pages, or the dev server's exact origin.
 * A prefix test would let `http://localhost:51730` pass for a dev server on port 5173.
 */
export function isInAppNavigation(target: string, devServerUrl?: string): boolean {
  let url: URL;
  try {
    url = new URL(target);
  } catch {
    return false;
  }
  if (url.protocol === 'file:') return true;
  if (!devServerUrl) return false;
  try {
    return url.origin === new URL(devServerUrl).origin;
  } catch {
    return false;
  }
}

function toElectronMenuTemplate(
  items: readonly NativeContextMenuOption[],
  finish: (id: string | null) => void,
): MenuItemConstructorOptions[] {
  return items.slice(0, 64).map((item) => {
    if (item.type === 'separator') return { type: 'separator' };
    if (item.type === 'submenu' && item.items?.length) {
      return {
        type: 'submenu',
        label: String(item.label ?? ''),
        enabled: item.enabled !== false,
        submenu: toElectronMenuTemplate(item.items, finish),
      };
    }
    return {
      type: 'normal',
      label: String(item.label ?? ''),
      enabled: item.enabled !== false,
      click: () => finish(item.id ?? null),
    };
  });
}

export async function showNativeContextMenu(
  window: BrowserWindow | undefined,
  items: readonly NativeContextMenuOption[],
): Promise<string | null> {
  if (!window || window.isDestroyed() || items.length === 0) return null;
  return new Promise<string | null>((resolve) => {
    let settled = false;
    const finish = (id: string | null) => {
      if (settled) return;
      settled = true;
      resolve(id);
    };
    const menu = Menu.buildFromTemplate(toElectronMenuTemplate(items, finish));
    menu.popup({ window, callback: () => finish(null) });
  });
}

export async function pickNativeTextFile(
  window: BrowserWindow | undefined,
  options?: PickTextFileOptions,
): Promise<PickedTextFile | null> {
  if (!window || window.isDestroyed()) return null;
  const result = await dialog.showOpenDialog(window, {
    title: options?.prompt ?? 'Open file',
    properties: ['openFile'],
  });
  const target = result.canceled ? undefined : result.filePaths[0];
  if (!target) return null;
  const raw = await readFile(target);
  const maxBytes = options?.maxBytes ?? MAX_PICKED_TEXT_FALLBACK_BYTES;
  if (raw.byteLength > maxBytes) {
    throw new Error(options?.maxBytesError ?? 'Selected file is too large.');
  }
  return { name: basename(target), text: raw.toString('utf8'), byteLength: raw.byteLength };
}

export function applyElectronTouchBar(
  window: BrowserWindow | undefined,
  snapshot: TouchBarSnapshot,
  onAction: (event: { id: string; revision: number }) => void,
): void {
  if (process.platform !== 'darwin' || !window || window.isDestroyed()) return;
  const parsed = parseTouchBarModel(snapshot);
  const revision = snapshot.revision;
  const buttons = parsed.items.map(
    (item) =>
      new TouchBar.TouchBarButton({
        label: item.label,
        enabled: !item.disabled,
        backgroundColor: item.selected ? '#3b82f6' : undefined,
        click: () => onAction({ id: item.id, revision }),
      }),
  );
  window.setTouchBar(buttons.length > 0 ? new TouchBar({ items: buttons }) : null);
}

/** Coordinates desktop haptics and system-audio driver/uplink lifecycle in Electron main. */
export class ElectronPlatformServices {
  private haptics?: DesktopHaptics;
  private stopHapticsSub?: () => void;
  private readonly audioLifecycle = createDesktopSystemAudioLifecycle();
  private disposeAudioCoordinator?: () => Promise<void>;
  private activeAudioRoute?: { readonly routeId: string; readonly stop: () => void };
  private driverStatus: SystemDriverUiStatus = {
    platform: process.platform,
    state: 'not_installed',
    coreAudioPresent: false,
    isDefaultOutput: false,
  };

  constructor(
    private readonly stateDirectory: string,
    private readonly isWindowActive: () => boolean,
    private readonly managementPort: HostMediaManagementPort,
    private readonly onHapticsChange: (state: HapticState) => void,
    private readonly onSystemAudioEvent: (event: ElectronSystemAudioEvent) => void,
  ) {}

  async start(): Promise<void> {
    this.haptics = await openDesktopHaptics(this.stateDirectory, this.isWindowActive).catch(
      () => undefined,
    );
    if (this.haptics) {
      this.stopHapticsSub = this.haptics.subscribe(() => {
        if (this.haptics) this.onHapticsChange(this.haptics.getSnapshot());
      });
    }

    void startDesktopSystemAudioCoordinator(
      this.audioLifecycle,
      (snap) => {
        this.driverStatus = snap;
        this.onSystemAudioEvent({ type: 'status', status: snap });
      },
      'electron',
    )
      .then((coord) => {
        this.disposeAudioCoordinator = coord.dispose;
        this.driverStatus = coord.initialStatus;
        this.onSystemAudioEvent({ type: 'status', status: coord.initialStatus });
      })
      .catch((err: unknown) => {
        this.driverStatus = {
          platform: process.platform,
          state: 'degraded',
          coreAudioPresent: false,
          isDefaultOutput: false,
          lastError: err instanceof Error ? err.message : String(err),
        };
        this.onSystemAudioEvent({ type: 'status', status: this.driverStatus });
      });
  }

  getHaptics(): HapticState {
    if (this.haptics) return this.haptics.getSnapshot();
    return {
      preferences: DEFAULT_HAPTICS,
      capability: 'unsupported',
      description: 'Haptic feedback is unavailable on this device.',
    };
  }

  async updateHaptics(patch: Partial<HapticPreferences>): Promise<HapticState> {
    if (!this.haptics) return this.getHaptics();
    const current = this.haptics.getSnapshot().preferences;
    await this.haptics.update({ ...current, ...patch });
    return this.haptics.getSnapshot();
  }

  performHaptic(kind: HapticEffect): void {
    this.haptics?.perform(kind);
  }

  async readClipboard(): Promise<string> {
    return await Promise.resolve(clipboard.readText());
  }

  writeClipboard(text: string): void {
    clipboard.writeText(String(text));
  }

  getSystemAudioStatus(): SystemDriverUiStatus {
    return this.driverStatus;
  }

  async installSystemAudio(confirmed: boolean): Promise<SystemDriverUiStatus> {
    this.driverStatus = { ...this.driverStatus, state: 'installing' };
    this.onSystemAudioEvent({ type: 'status', status: this.driverStatus });
    this.driverStatus = await this.audioLifecycle.installDriver(confirmed);
    this.onSystemAudioEvent({ type: 'status', status: this.driverStatus });
    return this.driverStatus;
  }

  async uninstallSystemAudio(confirmed: boolean): Promise<SystemDriverUiStatus> {
    this.driverStatus = await this.audioLifecycle.uninstallDriver(confirmed);
    this.onSystemAudioEvent({ type: 'status', status: this.driverStatus });
    return this.driverStatus;
  }

  async selectSystemAudioDefault(): Promise<SystemDriverUiStatus> {
    this.driverStatus = await this.audioLifecycle.switchOsDefaultToHausAudio();
    this.onSystemAudioEvent({ type: 'status', status: this.driverStatus });
    return this.driverStatus;
  }

  async restoreSystemAudioDefault(): Promise<boolean> {
    const restored = await this.audioLifecycle.restorePreviousDefaultOutput();
    this.driverStatus = await this.audioLifecycle.probeStatus(false);
    this.onSystemAudioEvent({ type: 'status', status: this.driverStatus });
    return restored;
  }

  startSystemAudioRoute(routeId: string): void {
    this.stopSystemAudioRoute();
    const stop = this.managementPort.startSystemAudio(
      routeId,
      (error) => {
        const message = error instanceof Error ? error.message : String(error);
        this.driverStatus = { ...this.driverStatus, state: 'degraded', lastError: message };
        this.onSystemAudioEvent({ type: 'error', routeId, message });
      },
      (diagnostics) => {
        this.driverStatus = { ...this.driverStatus, capture: diagnostics, lastError: undefined };
        this.onSystemAudioEvent({ type: 'diagnostics', routeId, diagnostics });
      },
    );
    this.activeAudioRoute = { routeId, stop };
  }

  stopSystemAudioRoute(routeId?: string): void {
    if (!this.activeAudioRoute) return;
    if (routeId && this.activeAudioRoute.routeId !== routeId) return;
    const { stop } = this.activeAudioRoute;
    this.activeAudioRoute = undefined;
    stop();
  }

  async dispose(): Promise<void> {
    this.stopSystemAudioRoute();
    this.stopHapticsSub?.();
    this.stopHapticsSub = undefined;
    this.haptics?.close();
    this.haptics = undefined;
    await this.disposeAudioCoordinator?.().catch(() => undefined);
    this.disposeAudioCoordinator = undefined;
  }
}
