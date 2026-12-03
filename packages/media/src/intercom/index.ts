/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import {
  authorizeMediaAction,
  evaluateIntercomDuplexCapability,
  PushToTalkWatchdog,
  resolveCameraTalkbackRouting,
  type CameraTalkbackDestinationConfig,
  type IntercomEndpointDescriptor,
  type IntercomMode,
  type IntercomSessionState,
  type MediaActorContext,
} from '@haus/core/media';
import type { HubReceiverCoordinator } from '../protocols/receiver-coordinator.js';

/**
 * Normalized Least Mean Squares (NLMS) Acoustic Echo Canceller.
 * Strictly requires an aligned local speaker reference signal (`hasReference === true`);
 * never fabricates echo cancellation when speaker rendering happens on an unmonitored external device.
 */
export class NlmsEchoCanceller {
  private readonly weights: Float32Array;
  private readonly refHistory: Float32Array;
  private writeIdx = 0;

  constructor(
    private readonly filterLength = 256,
    private readonly stepSizeMu = 0.25,
  ) {
    this.weights = new Float32Array(Math.max(32, filterLength));
    this.refHistory = new Float32Array(this.weights.length);
  }

  reset(): void {
    this.weights.fill(0);
    this.refHistory.fill(0);
    this.writeIdx = 0;
  }

  processFrame(
    micSamples: Float32Array,
    speakerReference: Float32Array | undefined,
    outputClean: Float32Array,
  ): { readonly aecApplied: boolean; readonly erleDb: number } {
    const n = Math.min(micSamples.length, outputClean.length);
    if (!speakerReference || speakerReference.length < n) {
      // No valid speaker reference available -> bypass honestly without claiming AEC
      outputClean.set(micSamples.subarray(0, n), 0);
      return { aecApplied: false, erleDb: 0 };
    }

    const taps = this.weights.length;
    const eps = 1e-6;
    let micEnergy = 0;
    let errEnergy = 0;

    for (let i = 0; i < n; i++) {
      const x = speakerReference[i]!;
      this.refHistory[this.writeIdx] = x;

      let echoEst = 0;
      let refPower = eps;
      let idx = this.writeIdx;
      for (let k = 0; k < taps; k++) {
        const rx = this.refHistory[idx]!;
        echoEst += this.weights[k]! * rx;
        refPower += rx * rx;
        idx = idx === 0 ? taps - 1 : idx - 1;
      }

      const d = micSamples[i]!;
      const err = d - echoEst;
      outputClean[i] = Math.max(-1, Math.min(1, err));

      micEnergy += d * d;
      errEnergy += err * err;

      const normMu = (this.stepSizeMu * err) / refPower;
      idx = this.writeIdx;
      for (let k = 0; k < taps; k++) {
        this.weights[k] = this.weights[k]! + normMu * this.refHistory[idx]!;
        idx = idx === 0 ? taps - 1 : idx - 1;
      }

      this.writeIdx = (this.writeIdx + 1) % taps;
    }

    const erleDb =
      micEnergy > 1e-9 ? Math.max(0, 10 * Math.log10(micEnergy / Math.max(1e-12, errEnergy))) : 0;
    return { aecApplied: true, erleDb };
  }
}

/**
 * Combined Intercom communication processor:
 * - Reference-gated NLMS AEC
 * - Smooth noise-floor gate (stationary hiss suppression)
 * - Safe Automatic Gain Control (capped at +12 dB max boost + -1 dBFS brickwall clamp)
 * - Energy + zero-crossing Voice Activity Detection (VAD)
 */
export class IntercomSpeechProcessor {
  private readonly aec: NlmsEchoCanceller;
  private noiseFloorRms = 0.004;
  private agcGain = 1.0;

  constructor(filterTaps = 256) {
    this.aec = new NlmsEchoCanceller(filterTaps);
  }

  process(
    micIn: Float32Array,
    speakerRef: Float32Array | undefined,
    out: Float32Array,
  ): {
    readonly speaking: boolean;
    readonly level: number;
    readonly aecApplied: boolean;
  } {
    const n = Math.min(micIn.length, out.length);
    if (n === 0) return { speaking: false, level: 0, aecApplied: false };

    const { aecApplied } = this.aec.processFrame(micIn, speakerRef, out);

    let sumSq = 0;
    let zeroCrossings = 0;
    for (let i = 0; i < n; i++) {
      const s = out[i]!;
      sumSq += s * s;
      if (i > 0 && s >= 0 !== out[i - 1]! >= 0) zeroCrossings++;
    }
    const rms = Math.sqrt(sumSq / n);

    if (rms < this.noiseFloorRms * 1.5) {
      this.noiseFloorRms = this.noiseFloorRms * 0.98 + rms * 0.02;
    } else {
      this.noiseFloorRms = Math.min(0.05, this.noiseFloorRms * 0.999 + rms * 0.001);
    }

    const zcr = zeroCrossings / n;
    const speaking = rms > Math.max(0.008, this.noiseFloorRms * 2.8) && zcr < 0.45;

    // Noise suppression gate during non-speech
    const gateGain = speaking ? 1.0 : 0.22;
    const targetRms = 0.18;
    const desiredAgc =
      speaking && rms > 0.005 ? Math.min(4.0, Math.max(0.25, targetRms / rms)) : this.agcGain;
    this.agcGain = this.agcGain * 0.9 + desiredAgc * 0.1;

    const totalGain = gateGain * this.agcGain;
    let peak = 0;
    for (let i = 0; i < n; i++) {
      const y = Math.max(-0.89, Math.min(0.89, out[i]! * totalGain)); // -1 dBFS safe ceiling
      out[i] = y;
      const abs = Math.abs(y);
      if (abs > peak) peak = abs;
    }

    return {
      speaking,
      level: Math.min(1, peak),
      aecApplied,
    };
  }
}

export interface ActiveIntercomCall {
  readonly callId: string;
  readonly initiatorUserId: string;
  readonly sourceEndpointId: string;
  readonly destinationIds: readonly string[];
  readonly mode: IntercomMode;
  readonly state: IntercomSessionState;
  readonly microphoneActive: boolean;
  readonly muted: boolean;
  readonly aecActive: boolean;
  readonly startedAtMs: number;
  readonly expiresAtMs: number;
}

export type IntercomDestinationAudioListener = (
  destinationId: string,
  call: ActiveIntercomCall,
  cleanPcm: Float32Array,
  telemetry: { readonly speaking: boolean; readonly level: number; readonly aecApplied: boolean },
) => void;

/**
 * Coordinates Haus Intercom sessions across Hubs, rooms, saved groups, mobile/desktop clients,
 * and cameras (including alternative camera talkback speakers), with playback ducking/restoration,
 * live AEC+AGC+VAD frame processing, and emergency-stop revocation.
 */
export class HausIntercomCoordinator {
  private readonly endpoints = new Map<string, IntercomEndpointDescriptor>();
  private readonly receivers = new Map<string, HubReceiverCoordinator>();
  private readonly calls = new Map<
    string,
    { call: ActiveIntercomCall; ptt: PushToTalkWatchdog; speech: IntercomSpeechProcessor }
  >();
  private readonly audioListeners = new Set<IntercomDestinationAudioListener>();
  private readonly maxCallDurationMs: number;

  onDestinationAudio(listener: IntercomDestinationAudioListener): () => void {
    this.audioListeners.add(listener);
    return () => this.audioListeners.delete(listener);
  }

  constructor(options?: { readonly maxCallDurationMs?: number }) {
    this.maxCallDurationMs = options?.maxCallDurationMs ?? 15 * 60_000;
  }

  registerEndpoint(endpoint: IntercomEndpointDescriptor): void {
    this.endpoints.set(endpoint.id, endpoint);
  }

  bindHubReceiver(hubId: string, coordinator: HubReceiverCoordinator): void {
    this.receivers.set(hubId, coordinator);
  }

  listEndpoints(): readonly IntercomEndpointDescriptor[] {
    return [...this.endpoints.values()];
  }

  startCall(input: {
    readonly callId: string;
    readonly actor: MediaActorContext;
    readonly sourceEndpointId: string;
    readonly destinationIds: readonly string[];
    readonly mode: IntercomMode;
    readonly nowMs?: number;
  }): ActiveIntercomCall {
    const now = input.nowMs ?? Date.now();
    const requiresTwoWay =
      input.mode === 'two-way-half-duplex' || input.mode === 'two-way-full-duplex';

    const auth = authorizeMediaAction({
      actor: input.actor,
      targetHomeId: input.actor.homeId,
      targetDeviceId: input.destinationIds[0] ?? 'intercom',
      targetScope: 'home-existing',
      requiredPermission: requiresTwoWay ? 'intercom:two-way' : 'intercom:announce',
      requiresMicrophone: true,
    });
    if (!auth.allowed) {
      throw new Error(`intercom_unauthorized:${auth.reason}`);
    }

    const targets = input.destinationIds
      .map((id) => this.endpoints.get(id))
      .filter((ep): ep is IntercomEndpointDescriptor => Boolean(ep));
    if (targets.length === 0) {
      throw new Error('intercom_no_valid_destinations');
    }

    let effectiveMode = input.mode;
    let aecActive = false;

    for (const ep of targets) {
      if (ep.incomingPolicy === 'do-not-disturb') {
        throw new Error(`intercom_do_not_disturb:${ep.id}`);
      }
      const cap = evaluateIntercomDuplexCapability(ep);
      if (!cap.canAnnounce) {
        throw new Error(`intercom_destination_unavailable:${ep.id}`);
      }
      if (effectiveMode === 'two-way-full-duplex' && !cap.canFullDuplexWithAec) {
        // Downgrade honestly to half-duplex rather than claiming AEC without an echo reference!
        effectiveMode = cap.canHalfDuplex ? 'two-way-half-duplex' : 'announce';
      } else if (effectiveMode === 'two-way-full-duplex' && cap.canFullDuplexWithAec) {
        aecActive = true;
      }

      if (ep.hubId && this.receivers.has(ep.hubId)) {
        this.receivers.get(ep.hubId)!.requestSessionAdmission({
          sessionId: input.callId,
          actor: input.actor,
          protocol: 'haus-native',
          priority: effectiveMode === 'announce' ? 'announcement' : 'intercom',
        });
      }
    }

    const ptt = new PushToTalkWatchdog();
    const micImmediatelyActive = effectiveMode !== 'push-to-talk';
    if (effectiveMode === 'push-to-talk') {
      // Wait for explicit engagePtt() so microphone never opens before button press
    }

    const call: ActiveIntercomCall = {
      callId: input.callId,
      initiatorUserId: input.actor.userId,
      sourceEndpointId: input.sourceEndpointId,
      destinationIds: targets.map((t) => t.id),
      mode: effectiveMode,
      state: micImmediatelyActive ? 'speaking' : 'ready',
      microphoneActive: micImmediatelyActive,
      muted: false,
      aecActive,
      startedAtMs: now,
      expiresAtMs: now + this.maxCallDurationMs,
    };

    this.calls.set(input.callId, {
      call,
      ptt,
      speech: new IntercomSpeechProcessor(256),
    });
    return call;
  }

  processAudioFrame(
    callId: string,
    micSamples: Float32Array,
    speakerReference?: Float32Array,
    nowMs = Date.now(),
  ): {
    readonly transmitted: boolean;
    readonly speaking: boolean;
    readonly level: number;
    readonly aecApplied: boolean;
    readonly deliveredDestinations: number;
  } {
    const entry = this.calls.get(callId);
    if (!entry) throw new Error('intercom_call_not_found');
    if (entry.call.muted || !entry.call.microphoneActive) {
      return {
        transmitted: false,
        speaking: false,
        level: 0,
        aecApplied: false,
        deliveredDestinations: 0,
      };
    }
    if (entry.call.mode === 'push-to-talk') {
      const chk = entry.ptt.check(nowMs);
      if (!chk.transmitting) {
        entry.call = { ...entry.call, state: 'ready', microphoneActive: false };
        return {
          transmitted: false,
          speaking: false,
          level: 0,
          aecApplied: false,
          deliveredDestinations: 0,
        };
      }
    }
    const cleanOut = new Float32Array(micSamples.length);
    const ref = entry.call.aecActive ? speakerReference : undefined;
    const stats = entry.speech.process(micSamples, ref, cleanOut);
    for (const destId of entry.call.destinationIds) {
      for (const listener of this.audioListeners) {
        listener(destId, entry.call, cleanOut, stats);
      }
    }
    return {
      transmitted: true,
      speaking: stats.speaking,
      level: stats.level,
      aecApplied: stats.aecApplied,
      deliveredDestinations: entry.call.destinationIds.length,
    };
  }

  engagePushToTalk(callId: string, nowMs = Date.now()): ActiveIntercomCall {
    const entry = this.calls.get(callId);
    if (!entry) throw new Error('intercom_call_not_found');
    entry.ptt.engage(nowMs);
    entry.call = { ...entry.call, state: 'speaking', microphoneActive: true, muted: false };
    return entry.call;
  }

  releasePushToTalk(callId: string): ActiveIntercomCall {
    const entry = this.calls.get(callId);
    if (!entry) throw new Error('intercom_call_not_found');
    entry.ptt.release();
    entry.call = { ...entry.call, state: 'ready', microphoneActive: false };
    return entry.call;
  }

  handleClientFocusLost(callId: string): ActiveIntercomCall | undefined {
    const entry = this.calls.get(callId);
    if (!entry) return undefined;
    if (entry.ptt.onFocusLost()) {
      entry.call = { ...entry.call, state: 'ready', microphoneActive: false };
    }
    return entry.call;
  }

  setMuted(callId: string, muted: boolean): ActiveIntercomCall {
    const entry = this.calls.get(callId);
    if (!entry) throw new Error('intercom_call_not_found');
    const shouldSpeak = !muted && entry.call.mode !== 'push-to-talk';
    entry.call = {
      ...entry.call,
      muted,
      microphoneActive: shouldSpeak,
      state: muted ? 'muted' : shouldSpeak ? 'speaking' : 'ready',
    };
    return entry.call;
  }

  endCall(callId: string): boolean {
    const entry = this.calls.get(callId);
    if (!entry) return false;
    entry.ptt.release();
    for (const destId of entry.call.destinationIds) {
      const ep = this.endpoints.get(destId);
      if (ep?.hubId) {
        this.receivers.get(ep.hubId)?.completeInterruption();
      }
    }
    this.calls.delete(callId);
    return true;
  }

  /**
   * Emergency stop: immediately revokes all active Intercom sessions, closes microphones,
   * and restores interrupted media receivers.
   */
  emergencyStopAll(): number {
    const ids = [...this.calls.keys()];
    for (const id of ids) {
      this.endCall(id);
    }
    return ids.length;
  }

  /**
   * Resolves a camera's configured Talkback speaker route (native camera speaker, nearby Haus Hub,
   * external media endpoint, or combined) while enforcing independent camera microphone consent!
   */
  resolveCameraTalkRoute(input: {
    readonly actor: MediaActorContext;
    readonly cameraEntityId: string;
    readonly cameraSupportsNativeTalkback: boolean;
    readonly destinationConfig?: CameraTalkbackDestinationConfig;
    readonly requestCameraMicrophoneListen?: boolean;
  }) {
    const cfg: CameraTalkbackDestinationConfig = input.destinationConfig ?? {
      cameraEntityId: input.cameraEntityId,
      mode: 'camera-native',
      cameraMicAuthorized: false,
      speakerVolumePct: 75,
    };

    if (input.requestCameraMicrophoneListen) {
      const micAuth = authorizeMediaAction({
        actor: input.actor,
        targetHomeId: input.actor.homeId,
        targetDeviceId: input.cameraEntityId,
        targetScope: 'home-existing',
        requiredPermission: 'intercom:camera-mic',
        requiresMicrophone: false,
      });
      if (!micAuth.allowed || !cfg.cameraMicAuthorized) {
        throw new Error('camera_microphone_not_authorized');
      }
    }

    return resolveCameraTalkbackRouting(cfg, input.cameraSupportsNativeTalkback);
  }

  listActiveCalls(nowMs = Date.now()): readonly ActiveIntercomCall[] {
    for (const [id, entry] of this.calls.entries()) {
      if (entry.call.expiresAtMs <= nowMs) {
        this.endCall(id);
        continue;
      }
      if (entry.call.mode === 'push-to-talk' && entry.call.microphoneActive) {
        const chk = entry.ptt.check(nowMs);
        if (!chk.transmitting) {
          entry.call = { ...entry.call, state: 'ready', microphoneActive: false };
        }
      }
    }
    return [...this.calls.values()].map((e) => e.call);
  }
}
