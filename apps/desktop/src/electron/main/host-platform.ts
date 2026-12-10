/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { clipboard, TouchBar, type BrowserWindow } from 'electron';
import type { HostMediaManagementPort } from '@haus/core/media';
import { DEFAULT_HAPTICS } from '@kgx/haptics';
import { openDesktopHaptics, type DesktopHaptics } from '@kgx/haptics/desktop';
import {
  createDesktopSystemAudioLifecycle,
  startDesktopSystemAudioCoordinator,
} from '@haus/media/system-audio';
import { parseTouchBarModel, type TouchBarSnapshot } from '@kgx/touchbar';
import type { SystemDriverUiStatus } from '@haus/ui/components';
import type { HapticEffect, HapticPreferences, HapticState } from '@kgx/haptics';
import type { ElectronSystemAudioEvent } from '../shared/electron-bridge.js';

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
