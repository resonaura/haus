/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import {
  partitionDestinationsByScope,
  type PartitionedDestinations,
  type PhysicalMediaDevice,
  type PlaybackProfileId,
  type SavedMediaGroup,
  type SavedSystemAudioRoute,
} from '@haus/core/media';

export interface VirtualSystemOutputDevice {
  readonly id: string;
  readonly displayName: string;
  readonly isPrimaryHausAudio: boolean;
  readonly linkedRouteId?: string;
}

export const DEFAULT_HAUS_AUDIO_DEVICE: VirtualSystemOutputDevice = {
  id: 'com.haus.audio.device.default',
  displayName: 'Haus Audio',
  isPrimaryHausAudio: true,
};

export type SystemAudioRouterEvent =
  | {
      readonly type: 'present-destination-picker';
      readonly virtualDevice: VirtualSystemOutputDevice;
      readonly partitioned: PartitionedDestinations;
      readonly savedGroups: readonly SavedMediaGroup[];
      readonly firstTimeSelection: boolean;
    }
  | {
      readonly type: 'route-activated';
      readonly virtualDevice: VirtualSystemOutputDevice;
      readonly destinationDeviceIds: readonly string[];
      readonly groupId?: string;
      readonly profile: PlaybackProfileId;
      readonly reconnectedAutomatically: boolean;
    }
  | {
      readonly type: 'route-interrupted';
      readonly virtualDevice: VirtualSystemOutputDevice;
      readonly reason: string;
      readonly recoveryAttempted: boolean;
      readonly canRestorePreviousOsOutput: boolean;
      readonly previousOsOutputId?: string;
      readonly alternativeDeviceIds: readonly string[];
    }
  | {
      readonly type: 'restored-previous-os-output';
      readonly previousOsOutputId: string;
    };

/**
 * Intelligent System Audio Routing Controller (Section 10):
 * - Detects when the user selects **Haus Audio** (or a named virtual device like *Living Room Haus*) in OS sound settings.
 * - Opens the shared destination picker immediately on first-time selection without nagging repeatedly.
 * - Auto-reconnects ONLY to explicitly authorized local/home routes—never initiating unexpected remote streaming!
 * - Prevents silent audio black-holes on failure/sleep-wake/crash by attempting bounded recovery and offering
 *   immediate fallback or automatic restoration of the user's previous OS default output device.
 * - Never activates microphones and prevents `source === destination` feedback loops.
 */
export class SystemAudioRouter {
  private readonly virtualDevices = new Map<string, VirtualSystemOutputDevice>([
    [DEFAULT_HAUS_AUDIO_DEVICE.id, DEFAULT_HAUS_AUDIO_DEVICE],
  ]);
  private readonly savedRoutes = new Map<string, SavedSystemAudioRoute>();
  private readonly listeners = new Set<(event: SystemAudioRouterEvent) => void>();
  private previousOsOutputId?: string;
  private activeVirtualDeviceId?: string;
  private activeDestinationIds: readonly string[] = [];
  private promptedWithoutRouteFor = new Set<string>();

  constructor(
    private readonly hostControl?: {
      readonly localMachinePhysicalDeviceId?: string;
      readonly setOsDefaultOutput?: (deviceId: string) => Promise<void>;
    },
  ) {}

  subscribe(listener: (event: SystemAudioRouterEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(event: SystemAudioRouterEvent): void {
    for (const listener of this.listeners) listener(event);
  }

  syncSavedRoutes(routes: Readonly<Record<string, SavedSystemAudioRoute>>): void {
    this.savedRoutes.clear();
    for (const [id, route] of Object.entries(routes)) {
      this.savedRoutes.set(id, route);
      if (route.virtualDeviceName && route.virtualDeviceName !== 'Haus Audio') {
        const devId = `com.haus.audio.route.${id}`;
        this.virtualDevices.set(devId, {
          id: devId,
          displayName: route.virtualDeviceName,
          isPrimaryHausAudio: false,
          linkedRouteId: id,
        });
      }
    }
  }

  listVirtualDevices(): readonly VirtualSystemOutputDevice[] {
    return [...this.virtualDevices.values()];
  }

  /**
   * Invoked when the OS notifies Haus that the default system output changed.
   */
  onOsDefaultOutputChanged(input: {
    readonly selectedDeviceId: string;
    readonly previousDeviceId?: string;
    readonly availableDestinations: readonly PhysicalMediaDevice[];
    readonly savedGroups: readonly SavedMediaGroup[];
    readonly clientIsRemote: boolean;
  }): SystemAudioRouterEvent | undefined {
    const virtualDev = this.virtualDevices.get(input.selectedDeviceId);
    if (!virtualDev) {
      this.previousOsOutputId = input.selectedDeviceId;
      this.activeVirtualDeviceId = undefined;
      this.activeDestinationIds = [];
      return undefined;
    }

    if (input.previousDeviceId && !this.virtualDevices.has(input.previousDeviceId)) {
      this.previousOsOutputId = input.previousDeviceId;
    }
    this.activeVirtualDeviceId = virtualDev.id;

    // Filter out self-loopback destinations (never let a machine stream its own system audio back into itself!).
    const safeDestinations = input.availableDestinations.filter(
      (d) => d.id !== this.hostControl?.localMachinePhysicalDeviceId,
    );
    const byId = new Map(safeDestinations.map((d) => [d.id, d]));

    const savedRoute = virtualDev.linkedRouteId
      ? this.savedRoutes.get(virtualDev.linkedRouteId)
      : this.savedRoutes.get('default');

    if (savedRoute && savedRoute.destinationDeviceIds.length > 0) {
      // Security & surprise rule (Section 10.2): never auto-start remote streaming unless explicitly authorized!
      const canAutoReconnect = input.clientIsRemote
        ? savedRoute.allowAuthorizedRemote
        : savedRoute.autoReconnectLocal;

      const reachableTargets = savedRoute.destinationDeviceIds.filter(
        (id) => byId.get(id)?.available,
      );
      if (canAutoReconnect && reachableTargets.length > 0) {
        this.activeDestinationIds = reachableTargets;
        this.promptedWithoutRouteFor.delete(virtualDev.id);
        const ev: SystemAudioRouterEvent = {
          type: 'route-activated',
          virtualDevice: virtualDev,
          destinationDeviceIds: reachableTargets,
          ...(savedRoute.groupId ? { groupId: savedRoute.groupId } : {}),
          profile: savedRoute.profile,
          reconnectedAutomatically: true,
        };
        this.emit(ev);
        return ev;
      }
    }

    const firstTime = !this.promptedWithoutRouteFor.has(virtualDev.id);
    this.promptedWithoutRouteFor.add(virtualDev.id);
    const pickerEvent: SystemAudioRouterEvent = {
      type: 'present-destination-picker',
      virtualDevice: virtualDev,
      partitioned: partitionDestinationsByScope(safeDestinations),
      savedGroups: input.savedGroups,
      firstTimeSelection: firstTime,
    };
    this.emit(pickerEvent);
    return pickerEvent;
  }

  /**
   * Establishes a user-chosen route and remembers the preference for future selections.
   */
  establishRoute(input: {
    readonly virtualDeviceId?: string;
    readonly destinationDeviceIds: readonly string[];
    readonly groupId?: string;
    readonly profile?: PlaybackProfileId;
    readonly rememberPreference?: boolean;
    readonly allowAuthorizedRemote?: boolean;
  }): SavedSystemAudioRoute {
    const virtualId = input.virtualDeviceId ?? DEFAULT_HAUS_AUDIO_DEVICE.id;
    const virtualDev = this.virtualDevices.get(virtualId) ?? DEFAULT_HAUS_AUDIO_DEVICE;

    const filteredTargets = input.destinationDeviceIds.filter(
      (id) => id !== this.hostControl?.localMachinePhysicalDeviceId,
    );
    if (filteredTargets.length === 0) {
      throw new Error('feedback_loop_or_empty_destination_rejected');
    }

    this.activeVirtualDeviceId = virtualDev.id;
    this.activeDestinationIds = filteredTargets;
    this.promptedWithoutRouteFor.delete(virtualDev.id);

    const routeKey = virtualDev.linkedRouteId ?? 'default';
    const routeRecord: SavedSystemAudioRoute = {
      id: routeKey,
      virtualDeviceName: virtualDev.displayName,
      destinationDeviceIds: filteredTargets,
      ...(input.groupId ? { groupId: input.groupId } : {}),
      profile: input.profile ?? 'music',
      autoReconnectLocal: input.rememberPreference !== false,
      allowAuthorizedRemote: Boolean(input.allowAuthorizedRemote),
      updatedAt: Date.now(),
    };
    if (input.rememberPreference !== false) {
      this.savedRoutes.set(routeKey, routeRecord);
    }

    this.emit({
      type: 'route-activated',
      virtualDevice: virtualDev,
      destinationDeviceIds: filteredTargets,
      ...(input.groupId ? { groupId: input.groupId } : {}),
      profile: routeRecord.profile,
      reconnectedAutomatically: false,
    });

    return routeRecord;
  }

  /**
   * Handles endpoint disappearance, sleep/wake disconnect, or transport failure without silent audio loss.
   */
  handleRouteFailure(input: {
    readonly reason: string;
    readonly availableDestinations: readonly PhysicalMediaDevice[];
  }): SystemAudioRouterEvent | undefined {
    if (!this.activeVirtualDeviceId) return undefined;
    const virtualDev =
      this.virtualDevices.get(this.activeVirtualDeviceId) ?? DEFAULT_HAUS_AUDIO_DEVICE;
    const stillReachable = this.activeDestinationIds.filter((id) =>
      input.availableDestinations.some((d) => d.id === id && d.available),
    );

    if (stillReachable.length > 0) {
      this.activeDestinationIds = stillReachable;
      const recovered: SystemAudioRouterEvent = {
        type: 'route-activated',
        virtualDevice: virtualDev,
        destinationDeviceIds: stillReachable,
        profile: 'music',
        reconnectedAutomatically: true,
      };
      this.emit(recovered);
      return recovered;
    }

    this.activeDestinationIds = [];
    const alternatives = input.availableDestinations
      .filter(
        (d) =>
          d.available &&
          d.scope === 'home-existing' &&
          d.id !== this.hostControl?.localMachinePhysicalDeviceId,
      )
      .map((d) => d.id);

    const interrupted: SystemAudioRouterEvent = {
      type: 'route-interrupted',
      virtualDevice: virtualDev,
      reason: input.reason,
      recoveryAttempted: true,
      canRestorePreviousOsOutput: Boolean(
        this.previousOsOutputId && this.hostControl?.setOsDefaultOutput,
      ),
      ...(this.previousOsOutputId ? { previousOsOutputId: this.previousOsOutputId } : {}),
      alternativeDeviceIds: alternatives,
    };
    this.emit(interrupted);
    return interrupted;
  }

  async restorePreviousOsDefaultOutput(): Promise<boolean> {
    if (!this.previousOsOutputId || !this.hostControl?.setOsDefaultOutput) {
      return false;
    }
    const target = this.previousOsOutputId;
    await this.hostControl.setOsDefaultOutput(target);
    this.activeVirtualDeviceId = undefined;
    this.activeDestinationIds = [];
    this.emit({ type: 'restored-previous-os-output', previousOsOutputId: target });
    return true;
  }
}
