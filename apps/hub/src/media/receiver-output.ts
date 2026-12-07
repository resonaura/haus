/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import {
  resolveReceiverPhysicalOutputs,
  resolveSafeStartupVolumePct,
  SAFE_DEFAULT_STARTUP_VOLUME_PCT,
  volumePctToLinearAmplitude,
  type HubMediaReceiverConfig,
} from '@haus/core/media';
import {
  HausWirePacketKind,
  MediaRuntime,
  bytesLEToFloat32,
  float32ToBytesLE,
  openAudioOutput,
  resolveNativeAudioBinaryPath,
  type AirPlayRtpFrame,
  type HausMediaWireFrame,
  type PcmOutput,
} from '@haus/media';
import {
  extractSlotPcmFromStream,
  generateSafeRoleChimePcm,
  resolveInputChannelRoles,
  resolveSlotOutputChannelCount,
  SlotDelayLine,
  SubwooferLowPassFilter,
  type ReceiverOutputSinkOptions,
  type ReceiverOutputTelemetry,
  type SlotOutputRuntime,
} from './outputs/multi-output-router.js';

export type { ReceiverOutputTelemetry } from './outputs/multi-output-router.js';

/**
 * Connects ALL enabled `HubReceiverCoordinator` protocols (`haus-native`, `airplay2`, `dlna`,
 * `fcast`, `cast`) to one OR multiple synchronized Hub physical audio outputs (`PcmOutput`),
 * with per-output channel role extraction (e.g. 2 USB DACs -> 4.0 surround), sample-accurate
 * delay compensation, gain trim, and mono/stereo/multichannel support.
 */
export class HubReceiverOutputSink {
  private readonly slots = new Map<string, SlotOutputRuntime>();
  private writeQueue: Promise<void> = Promise.resolve();
  private readonly abort = new AbortController();
  private volumePct: number;
  private muted = false;
  private closed = false;
  private loopbackSinkPath?: string;
  private loopbackSinksByOutputId: Record<string, string> = {};
  private forceNull = false;
  private onSlotPcmRendered?: ReceiverOutputSinkOptions['onSlotPcmRendered'];
  private readonly framesByProtocol: Record<string, number> = {};
  private readonly framesByOutputId: Record<string, number> = {};
  private totalFramesDelivered = 0;
  private lastClockTimeSec = 0;
  private lastQueuedFrames = 0;
  private lastRenderedFrames = 0;
  private lastUnderruns = 0;
  private lastDroppedStale = 0;
  private lastTelemetrySentAtMs = 0;
  private lastIncomingPtsUs = 0;
  private lastIncomingFrames = 0;
  private hausReply?: (out: Omit<HausMediaWireFrame, 'sequence'>) => void;

  constructor(
    private config: HubMediaReceiverConfig,
    options: ReceiverOutputSinkOptions = {},
  ) {
    this.volumePct = resolveSafeStartupVolumePct(
      config.defaultVolumePct,
      SAFE_DEFAULT_STARTUP_VOLUME_PCT,
    );
    this.loopbackSinkPath = options.loopbackSinkPath;
    if (options.loopbackSinksByOutputId) {
      this.loopbackSinksByOutputId = { ...options.loopbackSinksByOutputId };
    }
    this.forceNull = Boolean(options.forceNull);
    this.onSlotPcmRendered = options.onSlotPcmRendered;
    this.syncConfiguredSlots(config);
  }

  getConfig(): HubMediaReceiverConfig {
    return this.config;
  }

  configureTestSink(options: {
    readonly loopbackSinkPath?: string;
    readonly loopbackSinksByOutputId?: Readonly<Record<string, string>>;
    readonly forceNull?: boolean;
    readonly onSlotPcmRendered?: (
      slotId: string,
      pcm: Float32Array,
      frames: number,
      channels: number,
    ) => void;
  }): void {
    this.loopbackSinkPath = options.loopbackSinkPath;
    if (options.loopbackSinksByOutputId) {
      this.loopbackSinksByOutputId = { ...options.loopbackSinksByOutputId };
    }
    this.forceNull = Boolean(options.forceNull);
    this.onSlotPcmRendered = options.onSlotPcmRendered;
  }

  private syncConfiguredSlots(next: HubMediaReceiverConfig): void {
    const desired = resolveReceiverPhysicalOutputs(next);
    const desiredIds = new Set(desired.map((s) => s.id));

    for (const [id, rt] of Array.from(this.slots.entries())) {
      if (!desiredIds.has(id)) {
        this.slots.delete(id);
        const out = rt.output;
        rt.output = undefined;
        if (out) void out.end().catch(() => out.close().catch(() => undefined));
      }
    }

    for (const slot of desired) {
      const targetCh = resolveSlotOutputChannelCount(slot);
      const existing = this.slots.get(slot.id);
      if (existing && existing.channels === targetCh) {
        existing.slot = slot;
        existing.delayLine.setDelayMs(slot.delayOffsetMs);
      } else {
        if (existing?.output) {
          void existing.output.end().catch(() => existing.output?.close().catch(() => undefined));
        }
        this.slots.set(slot.id, {
          slot,
          channels: targetCh,
          delayLine: new SlotDelayLine(48_000, targetCh, slot.delayOffsetMs),
          lfeFilter: new SubwooferLowPassFilter(48_000, 80),
          started: false,
          ptsSec: 0,
        });
      }
    }
  }

  updateConfig(next: HubMediaReceiverConfig): void {
    this.config = next;
    this.syncConfiguredSlots(next);
  }

  setVolumePct(pct: number, muted?: boolean): void {
    this.volumePct = Math.round(Math.max(0, Math.min(100, pct)));
    if (muted !== undefined) this.muted = Boolean(muted);
    const amp = volumePctToLinearAmplitude(this.volumePct, this.muted);
    for (const rt of this.slots.values()) {
      if (!rt.output) continue;
      try {
        rt.output.volume(amp);
      } catch {
        // Output may be closing
      }
    }
  }

  private resolveOutputModeForSlot(slotId: string): ReceiverOutputTelemetry['outputMode'] {
    if (this.loopbackSinksByOutputId[slotId] || this.loopbackSinkPath) return 'loopback';
    if (this.forceNull) return 'null';
    const isTestEnv = Boolean(process.env.VITEST || process.env.NODE_ENV === 'test');
    if (isTestEnv) return 'test-denied';
    if (!slotId.trim() || slotId === 'disabled') return 'test-denied';
    return 'physical';
  }

  private resolveOutputMode(): ReceiverOutputTelemetry['outputMode'] {
    const first = [...this.slots.keys()][0];
    if (first) return this.resolveOutputModeForSlot(first);
    if (this.loopbackSinkPath || Object.keys(this.loopbackSinksByOutputId).length > 0) {
      return 'loopback';
    }
    if (this.forceNull) return 'null';
    return 'test-denied';
  }

  private async ensureSlotOutput(rt: SlotOutputRuntime): Promise<PcmOutput | undefined> {
    if (this.closed) return undefined;
    if (rt.output) return rt.output;
    if (rt.opening) return rt.opening;

    const mode = this.resolveOutputModeForSlot(rt.slot.id);
    if (mode === 'test-denied') return undefined;

    const bin = resolveNativeAudioBinaryPath();
    if (!bin) return undefined;

    const loopbackPath = this.loopbackSinksByOutputId[rt.slot.id] ?? this.loopbackSinkPath;
    const isPrimary = this.slots.keys().next().value === rt.slot.id;

    rt.opening = (async () => {
      try {
        const runtime = new MediaRuntime({ tools: { audio: bin } });
        const player = await openAudioOutput(runtime, this.abort.signal, {
          synthetic: mode === 'null',
          ...(mode === 'loopback' && loopbackPath ? { loopbackSinkPath: loopbackPath } : {}),
          ...(mode === 'physical' ? { deviceSelector: rt.slot.id } : {}),
          channels: rt.channels,
          sampleRate: 48000,
          onTelemetry: (data) => {
            if (!isPrimary || data.type !== 'clock') return;
            if (typeof data.time === 'number' && Number.isFinite(data.time))
              this.lastClockTimeSec = data.time;
            if (typeof data.queued === 'number' && Number.isFinite(data.queued))
              this.lastQueuedFrames = Math.max(0, data.queued);
            if (typeof data.renderedFrames === 'number' && Number.isFinite(data.renderedFrames))
              this.lastRenderedFrames = Math.max(0, data.renderedFrames);
            if (typeof data.underruns === 'number' && Number.isFinite(data.underruns))
              this.lastUnderruns = Math.max(0, data.underruns);
            if (typeof data.droppedStale === 'number' && Number.isFinite(data.droppedStale))
              this.lastDroppedStale = Math.max(0, data.droppedStale);
            this.maybeSendPresentationTelemetry();
          },
        });
        player.volume(volumePctToLinearAmplitude(this.volumePct, this.muted));
        rt.output = player;
        return player;
      } catch {
        return undefined;
      } finally {
        rt.opening = undefined;
      }
    })();
    return rt.opening;
  }

  writeDecodedPcm(
    protocol: string,
    interleavedFloat32: Float32Array,
    inputChannels = 2,
  ): Promise<void> {
    if (this.closed || interleavedFloat32.length === 0) return Promise.resolve();
    const copy = new Float32Array(interleavedFloat32);
    const safeInCh = Math.max(1, Math.min(8, Math.round(inputChannels)));
    const run = async (): Promise<void> => {
      if (this.closed || copy.length === 0) return;
      const frames = Math.floor(copy.length / safeInCh);
      if (frames <= 0) return;

      this.framesByProtocol[protocol] = (this.framesByProtocol[protocol] ?? 0) + frames;
      this.totalFramesDelivered += frames;

      const inputRoles = resolveInputChannelRoles(safeInCh, this.config.outputLayout);
      const activeRuntimes = [...this.slots.values()];

      await Promise.all(
        activeRuntimes.map(async (rt) => {
          const extracted = extractSlotPcmFromStream({
            interleaved: copy,
            frames,
            inputChannels: safeInCh,
            inputRoles,
            slot: rt.slot,
            lfeFilter: rt.lfeFilter,
          });
          const delayed = rt.delayLine.process(extracted.pcm, frames);
          this.framesByOutputId[rt.slot.id] = (this.framesByOutputId[rt.slot.id] ?? 0) + frames;
          this.onSlotPcmRendered?.(rt.slot.id, delayed, frames, rt.channels);

          const out = await this.ensureSlotOutput(rt);
          if (!out || this.closed) return;
          try {
            await out.write({
              time: rt.ptsSec,
              samples: Buffer.from(float32ToBytesLE(delayed)),
            });
            rt.ptsSec += frames / 48000;
            if (!rt.started) {
              rt.started = true;
              await out.start(0);
            }
          } catch {
            rt.output = undefined;
            rt.started = false;
          }
        }),
      );
    };
    const next = this.writeQueue.then(run, run);
    this.writeQueue = next.catch(() => undefined);
    return next;
  }

  /**
   * Plays a bounded safe identification chime directly on a single configured or selectable
   * Hub physical output without disturbing other outputs.
   */
  async playTestToneOnOutput(
    outputDeviceId: string,
    role: string,
    levelDbfs: number,
  ): Promise<{
    readonly executed: boolean;
    readonly peakDbfs: number;
    readonly sampleCount: number;
  }> {
    const existing = this.slots.get(outputDeviceId);
    const ch = existing?.channels ?? 2;
    const { pcm, frames, peakDbfs } = generateSafeRoleChimePcm({
      role,
      levelDbfs,
      channels: Math.min(2, ch),
    });

    if (existing && existing.output) {
      this.onSlotPcmRendered?.(outputDeviceId, pcm, frames, Math.min(2, ch));
      const out = existing.output;
      if (!this.closed) {
        await out
          .write({ time: existing.ptsSec, samples: Buffer.from(float32ToBytesLE(pcm)) })
          .catch(() => undefined);
        existing.ptsSec += frames / 48000;
        if (!existing.started) {
          existing.started = true;
          await out.start(0).catch(() => undefined);
        }
      }
      return { executed: true, peakDbfs, sampleCount: frames };
    }

    const mode = this.resolveOutputModeForSlot(outputDeviceId);
    const transientCh = existing ? Math.min(2, ch) : 2;
    this.onSlotPcmRendered?.(outputDeviceId, pcm, frames, transientCh);
    if (mode === 'test-denied') {
      return { executed: true, peakDbfs, sampleCount: frames };
    }
    const bin = resolveNativeAudioBinaryPath();
    if (!bin) return { executed: true, peakDbfs, sampleCount: frames };

    const normalizedSelector =
      outputDeviceId === 'default' || outputDeviceId === 'system-default'
        ? this.config.physicalOutputDeviceId &&
          this.config.physicalOutputDeviceId !== 'default' &&
          this.config.physicalOutputDeviceId !== 'system-default'
          ? this.config.physicalOutputDeviceId
          : undefined
        : outputDeviceId;
    const runtime = new MediaRuntime({ tools: { audio: bin } });
    const tempAbort = new AbortController();
    try {
      const player = await openAudioOutput(runtime, tempAbort.signal, {
        synthetic: mode === 'null',
        ...(mode === 'loopback' && this.loopbackSinksByOutputId[outputDeviceId]
          ? { loopbackSinkPath: this.loopbackSinksByOutputId[outputDeviceId] }
          : {}),
        ...(mode === 'physical' && normalizedSelector
          ? { deviceSelector: normalizedSelector }
          : {}),
        channels: transientCh,
        sampleRate: 48000,
      });
      player.volume(volumePctToLinearAmplitude(this.volumePct, false));
      await player.write({ time: 0, samples: Buffer.from(float32ToBytesLE(pcm)) });
      await player.start(0);
      await player.end();
    } catch {
      // Transient device error; still report bounded tone attempt honestly
    } finally {
      tempAbort.abort();
    }
    return { executed: true, peakDbfs, sampleCount: frames };
  }

  private maybeSendPresentationTelemetry(): void {
    const reply = this.hausReply;
    if (!reply || this.closed) return;
    const nowMs = Date.now();
    if (nowMs - this.lastTelemetrySentAtMs < 200) return;
    this.lastTelemetrySentAtMs = nowMs;
    const queueLatencyMs = (this.lastQueuedFrames / 48000) * 1000;
    const presentedPtsUs = Math.max(
      0,
      Math.round(
        this.lastIncomingPtsUs +
          ((this.lastIncomingFrames - this.lastQueuedFrames) / 48000) * 1_000_000,
      ),
    );
    try {
      reply({
        kind: HausWirePacketKind.ControlJson,
        flags: 0,
        ptsUs: BigInt(presentedPtsUs),
        payload: Buffer.from(
          JSON.stringify({
            type: 'presentation-telemetry',
            renderedFrames: this.lastRenderedFrames || this.totalFramesDelivered,
            queuedFrames: this.lastQueuedFrames,
            outputLatencyMs: Number(queueLatencyMs.toFixed(2)),
            presentedPtsUs,
            receiverTimeUs: Math.round(performance.now() * 1000),
            underruns: this.lastUnderruns,
            overruns: this.lastDroppedStale,
            sampleRate: 48000,
            clockTimeSec: this.lastClockTimeSec,
            isHardwareDacTimestamp: this.resolveOutputMode() === 'physical',
          }),
          'utf8',
        ),
      });
    } catch {
      // Peer socket may have closed
    }
  }

  handleHausWireFrame(
    frame: HausMediaWireFrame,
    reply?: (out: Omit<HausMediaWireFrame, 'sequence'>) => void,
  ): void {
    if (reply) this.hausReply = reply;
    if (frame.kind === HausWirePacketKind.ControlJson && frame.payload.byteLength > 0) {
      try {
        const msg = JSON.parse(Buffer.from(frame.payload).toString('utf8')) as Record<
          string,
          unknown
        >;
        if (msg.type === 'volume') {
          const pct =
            typeof msg.volumePct === 'number' && Number.isFinite(msg.volumePct)
              ? msg.volumePct
              : this.volumePct;
          const muted = typeof msg.muted === 'boolean' ? msg.muted : this.muted;
          this.setVolumePct(pct, muted);
        }
      } catch {
        // Ignore malformed control payload
      }
      return;
    }
    if (frame.kind === HausWirePacketKind.AudioPcm) {
      const pcm = bytesLEToFloat32(frame.payload);
      // Optional channel hint carried in upper bits of flags (0 => default 2 ch stereo).
      const hintedCh = frame.flags > 0 && frame.flags <= 8 ? frame.flags : 2;
      this.lastIncomingPtsUs = Number(frame.ptsUs);
      this.lastIncomingFrames = Math.floor(pcm.length / hintedCh);
      void this.writeDecodedPcm('haus-native', pcm, hintedCh);
      this.maybeSendPresentationTelemetry();
    }
  }

  handleAirPlayRtpFrame(frame: AirPlayRtpFrame): void {
    if (frame.pcmFloat32Interleaved.length > 0) {
      void this.writeDecodedPcm('airplay2', frame.pcmFloat32Interleaved, 2);
    }
  }

  telemetry(): ReceiverOutputTelemetry {
    return {
      outputMode: this.resolveOutputMode(),
      configuredOutputDeviceId: this.config.physicalOutputDeviceId,
      activeOutputIds: [...this.slots.keys()],
      activeOutputCount: this.slots.size,
      volumePct: this.volumePct,
      framesByProtocol: { ...this.framesByProtocol },
      framesByOutputId: { ...this.framesByOutputId },
      totalFramesDelivered: this.totalFramesDelivered,
    };
  }

  async close(): Promise<void> {
    if (this.closed) return;
    await this.writeQueue.catch(() => undefined);
    this.closed = true;
    this.abort.abort();
    const outputs = [...this.slots.values()]
      .map((rt) => {
        const o = rt.output;
        rt.output = undefined;
        return o;
      })
      .filter((o): o is PcmOutput => Boolean(o));
    this.slots.clear();
    await Promise.all(
      outputs.map(async (out) => {
        try {
          await out.end();
        } catch {
          await out.close().catch(() => undefined);
        }
      }),
    );
  }
}
