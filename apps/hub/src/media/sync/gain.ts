/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import {
  computeEffectiveEndpointGain,
  normalizeVolumePct,
  resolveSafeStartupVolumePct,
  SAFE_DEFAULT_STARTUP_VOLUME_PCT,
  type MediaProtocolId,
  type PhysicalMediaDevice,
  type SavedMediaGroup,
} from '@haus/core/media';
import type { NativeRouteDspPipeline } from '../native-route-pipeline.js';
import type { PooledRouteSinkBinding } from '../sender-pool.js';

interface EndpointGainEntry {
  readonly protocol: MediaProtocolId;
  readonly trimDb: number;
  volumePct: number;
  ratio: number;
  muted: boolean;
  softwareGainActive: boolean;
  linearGain: number;
  controlRevision: number;
  pendingControl: Promise<void>;
}

export class RouteGainController {
  private masterVolumePct: number;
  private masterMuted: boolean;
  private readonly entries = new Map<string, EndpointGainEntry>();
  private readonly forceSoftwareGain: boolean;

  constructor(
    private readonly input: {
      readonly targets: readonly PhysicalMediaDevice[];
      readonly savedGroup?: SavedMediaGroup;
      readonly initialVolumePct?: number;
      readonly initialMuted?: boolean;
      readonly gainAuthority?: 'auto' | 'software-pcm';
      readonly nativePipeline?: NativeRouteDspPipeline;
      readonly sinkBindings?: ReadonlyMap<string, PooledRouteSinkBinding>;
    },
  ) {
    this.forceSoftwareGain = input.gainAuthority === 'software-pcm';
    this.masterVolumePct = resolveSafeStartupVolumePct(
      input.initialVolumePct ?? input.savedGroup?.masterVolumePct,
      SAFE_DEFAULT_STARTUP_VOLUME_PCT,
    );
    this.masterMuted = Boolean(input.initialMuted);

    for (const dev of input.targets) {
      const member = input.savedGroup?.members.find((m) => m.physicalDeviceId === dev.id);
      const binding = input.sinkBindings?.get(dev.id);
      const protocol =
        binding?.protocol ?? member?.protocolOverride ?? dev.preferredProtocol ?? 'haus-native';
      const softwareGainActive =
        this.forceSoftwareGain || protocol === 'physical' || protocol === 'bluetooth';
      const entry: EndpointGainEntry = {
        protocol,
        trimDb: member?.volumeTrimDb ?? 0,
        volumePct: this.masterVolumePct,
        ratio: 1,
        muted: Boolean(member?.muted),
        softwareGainActive,
        linearGain: 0,
        controlRevision: 0,
        pendingControl: Promise.resolve(),
      };
      this.entries.set(dev.id, entry);
    }
  }

  getMasterVolumePct(): number {
    return this.masterVolumePct;
  }

  isMasterMuted(): boolean {
    return this.masterMuted;
  }

  getEndpointVolumesPct(): Record<string, number> {
    const out: Record<string, number> = {};
    for (const [id, e] of this.entries) out[id] = e.volumePct;
    return out;
  }

  getEndpointMuted(): Record<string, boolean> {
    const out: Record<string, boolean> = {};
    for (const [id, e] of this.entries) out[id] = e.muted;
    return out;
  }

  getSoftwareLinearGain(deviceId: string): number {
    return this.entries.get(deviceId)?.linearGain ?? 1;
  }

  setSoftwareGainAuthority(deviceId: string, softwarePcm: boolean, instant = false): void {
    const entry = this.entries.get(deviceId);
    if (!entry) return;
    entry.softwareGainActive = softwarePcm || this.forceSoftwareGain;
    void this.syncEndpoint(deviceId, instant);
  }

  async applyInitial(instant = false): Promise<void> {
    await Promise.all([...this.entries.keys()].map((id) => this.syncEndpoint(id, instant)));
  }

  async setMasterVolumePct(nextPct: number, instant = false): Promise<void> {
    if (!Number.isFinite(nextPct) || nextPct < 0 || nextPct > 100)
      throw new Error('invalid_volume_pct');
    this.masterVolumePct = normalizeVolumePct(nextPct, this.masterVolumePct);
    for (const entry of this.entries.values()) {
      entry.volumePct = normalizeVolumePct(
        this.masterVolumePct * entry.ratio,
        this.masterVolumePct,
      );
    }
    await Promise.all([...this.entries.keys()].map((id) => this.syncEndpoint(id, instant)));
  }

  async setMasterMuted(muted: boolean, instant = false): Promise<void> {
    if (typeof muted !== 'boolean') throw new Error('invalid_mute_flag');
    this.masterMuted = Boolean(muted);
    await Promise.all([...this.entries.keys()].map((id) => this.syncEndpoint(id, instant)));
  }

  async setEndpointVolume(
    deviceId: string,
    opts: { readonly volumePct?: number; readonly muted?: boolean; readonly instant?: boolean },
  ): Promise<void> {
    const entry = this.entries.get(deviceId);
    if (!entry) return;
    if (opts.volumePct !== undefined) {
      if (!Number.isFinite(opts.volumePct) || opts.volumePct < 0 || opts.volumePct > 100)
        throw new Error('invalid_volume_pct');
      entry.volumePct = normalizeVolumePct(opts.volumePct, entry.volumePct);
      entry.ratio = this.masterVolumePct > 0 ? entry.volumePct / this.masterVolumePct : 1;
    }
    if (opts.muted !== undefined) {
      if (typeof opts.muted !== 'boolean') throw new Error('invalid_mute_flag');
      entry.muted = Boolean(opts.muted);
    }
    await this.syncEndpoint(deviceId, Boolean(opts.instant));
  }

  private async syncEndpoint(deviceId: string, instant: boolean): Promise<void> {
    const entry = this.entries.get(deviceId);
    if (!entry) return;
    const revision = ++entry.controlRevision;
    const resolved = computeEffectiveEndpointGain({
      masterVolumePct: this.masterVolumePct,
      masterMuted: this.masterMuted,
      endpointVolumePct: entry.volumePct,
      endpointMuted: entry.muted,
      endpointTrimDb: entry.trimDb,
    });

    const useSoftware = entry.softwareGainActive || resolved.effectiveMuted;
    // Keep digital attenuation in force while protocol gain is pending or rejected.
    entry.linearGain = resolved.linearAmplitude;
    this.input.nativePipeline?.updateSinkVolume(deviceId, resolved.linearAmplitude, instant);

    const binding = this.input.sinkBindings?.get(deviceId);
    if (!binding) return;
    const apply = async () => {
      if (entry.controlRevision !== revision) return;
      try {
        await binding.setVolumePct(resolved.effectiveVolumePct, resolved.effectiveMuted);
        if (!useSoftware && entry.controlRevision === revision) {
          entry.linearGain = 1;
          this.input.nativePipeline?.updateSinkVolume(deviceId, 1, instant);
        }
      } catch {
        if (entry.controlRevision !== revision) return;
        // Hardware/protocol rejected remote volume control: retain software PCM attenuation.
        entry.softwareGainActive = true;
        entry.linearGain = resolved.linearAmplitude;
        this.input.nativePipeline?.updateSinkVolume(deviceId, resolved.linearAmplitude, instant);
      }
    };
    entry.pendingControl = entry.pendingControl.then(apply);
    await entry.pendingControl;
  }
}
