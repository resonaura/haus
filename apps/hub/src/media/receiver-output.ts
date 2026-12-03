/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import {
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

export interface ReceiverOutputTelemetry {
  readonly outputMode: 'physical' | 'loopback' | 'null' | 'test-denied';
  readonly configuredOutputDeviceId?: string;
  readonly volumePct: number;
  readonly framesByProtocol: Readonly<Record<string, number>>;
  readonly totalFramesDelivered: number;
}

/**
 * Connects ALL enabled `HubReceiverCoordinator` protocols (`haus-native`, `airplay2`, `dlna`,
 * `fcast`, `cast`) to an explicit user-configured audio output (`NativePcmOutput`) in production,
 * or to an explicit null/loopback sink in isolated tests (keeping tests deny-by-default for
 * physical speakers without requiring undocumented env vars in production!).
 */
export class HubReceiverOutputSink {
  private output?: PcmOutput;
  private opening?: Promise<PcmOutput | undefined>;
  private writeQueue: Promise<void> = Promise.resolve();
  private readonly abort = new AbortController();
  private volumePct: number;
  private muted = false;
  private ptsSec = 0;
  private started = false;
  private closed = false;
  private loopbackSinkPath?: string;
  private forceNull = false;
  private readonly framesByProtocol: Record<string, number> = {};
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
    options: {
      readonly loopbackSinkPath?: string;
      readonly forceNull?: boolean;
    } = {},
  ) {
    this.volumePct = resolveSafeStartupVolumePct(
      config.defaultVolumePct,
      SAFE_DEFAULT_STARTUP_VOLUME_PCT,
    );
    this.loopbackSinkPath = options.loopbackSinkPath;
    this.forceNull = Boolean(options.forceNull);
  }

  configureTestSink(options: {
    readonly loopbackSinkPath?: string;
    readonly forceNull?: boolean;
  }): void {
    this.loopbackSinkPath = options.loopbackSinkPath;
    this.forceNull = Boolean(options.forceNull);
  }

  updateConfig(next: HubMediaReceiverConfig): void {
    this.config = next;
  }

  setVolumePct(pct: number, muted?: boolean): void {
    this.volumePct = Math.round(Math.max(0, Math.min(100, pct)));
    if (muted !== undefined) this.muted = Boolean(muted);
    if (this.output) {
      try {
        this.output.volume(volumePctToLinearAmplitude(this.volumePct, this.muted));
      } catch {
        // Output may be closing
      }
    }
  }

  private resolveOutputMode(): ReceiverOutputTelemetry['outputMode'] {
    if (this.loopbackSinkPath) return 'loopback';
    if (this.forceNull) return 'null';
    const isTestEnv = Boolean(process.env.VITEST || process.env.NODE_ENV === 'test');
    if (isTestEnv) return 'test-denied';
    const configured = this.config.physicalOutputDeviceId?.trim();
    if (!configured || configured === 'disabled') return 'test-denied';
    return 'physical';
  }

  private async ensureOutput(): Promise<PcmOutput | undefined> {
    if (this.closed) return undefined;
    if (this.output) return this.output;
    if (this.opening) return this.opening;

    const mode = this.resolveOutputMode();
    if (mode === 'test-denied') return undefined;

    const bin = resolveNativeAudioBinaryPath();
    if (!bin) return undefined;

    this.opening = (async () => {
      try {
        const runtime = new MediaRuntime({ tools: { audio: bin } });
        const player = await openAudioOutput(runtime, this.abort.signal, {
          synthetic: mode === 'null',
          ...(mode === 'loopback' && this.loopbackSinkPath
            ? { loopbackSinkPath: this.loopbackSinkPath }
            : {}),
          ...(mode === 'physical' && this.config.physicalOutputDeviceId
            ? { deviceSelector: this.config.physicalOutputDeviceId }
            : {}),
          channels: 2,
          sampleRate: 48000,
          onTelemetry: (data) => {
            if (data.type !== 'clock') return;
            if (typeof data.time === 'number' && Number.isFinite(data.time)) {
              this.lastClockTimeSec = data.time;
            }
            if (typeof data.queued === 'number' && Number.isFinite(data.queued)) {
              this.lastQueuedFrames = Math.max(0, data.queued);
            }
            if (typeof data.renderedFrames === 'number' && Number.isFinite(data.renderedFrames)) {
              this.lastRenderedFrames = Math.max(0, data.renderedFrames);
            }
            if (typeof data.underruns === 'number' && Number.isFinite(data.underruns)) {
              this.lastUnderruns = Math.max(0, data.underruns);
            }
            if (typeof data.droppedStale === 'number' && Number.isFinite(data.droppedStale)) {
              this.lastDroppedStale = Math.max(0, data.droppedStale);
            }
            this.maybeSendPresentationTelemetry();
          },
        });
        player.volume(volumePctToLinearAmplitude(this.volumePct, this.muted));
        this.output = player;
        return player;
      } catch {
        return undefined;
      } finally {
        this.opening = undefined;
      }
    })();
    return this.opening;
  }

  writeDecodedPcm(protocol: string, interleavedStereoFloat32: Float32Array): Promise<void> {
    if (this.closed || interleavedStereoFloat32.length === 0) return Promise.resolve();
    const copy = new Float32Array(interleavedStereoFloat32);
    const run = async (): Promise<void> => {
      if (this.closed || copy.length === 0) return;
      const frames = Math.floor(copy.length / 2);
      if (frames <= 0) return;

      this.framesByProtocol[protocol] = (this.framesByProtocol[protocol] ?? 0) + frames;
      this.totalFramesDelivered += frames;

      const out = await this.ensureOutput();
      if (!out || this.closed) return;
      try {
        const aligned = copy.subarray(0, frames * 2);
        await out.write({
          time: this.ptsSec,
          samples: Buffer.from(float32ToBytesLE(aligned)),
        });
        this.ptsSec += frames / 48000;
        if (!this.started) {
          this.started = true;
          await out.start(0);
        }
      } catch {
        // Output closed or unavailable; next frame retries lazily
        this.output = undefined;
        this.started = false;
      }
    };
    const next = this.writeQueue.then(run, run);
    this.writeQueue = next.catch(() => undefined);
    return next;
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
      this.lastIncomingPtsUs = Number(frame.ptsUs);
      this.lastIncomingFrames = Math.floor(pcm.length / 2);
      void this.writeDecodedPcm('haus-native', pcm);
      this.maybeSendPresentationTelemetry();
    }
  }

  handleAirPlayRtpFrame(frame: AirPlayRtpFrame): void {
    if (frame.pcmFloat32Interleaved.length > 0) {
      void this.writeDecodedPcm('airplay2', frame.pcmFloat32Interleaved);
    }
  }

  telemetry(): ReceiverOutputTelemetry {
    return {
      outputMode: this.resolveOutputMode(),
      configuredOutputDeviceId: this.config.physicalOutputDeviceId,
      volumePct: this.volumePct,
      framesByProtocol: { ...this.framesByProtocol },
      totalFramesDelivered: this.totalFramesDelivered,
    };
  }

  async close(): Promise<void> {
    if (this.closed) return;
    await this.writeQueue.catch(() => undefined);
    this.closed = true;
    this.abort.abort();
    const out = this.output;
    this.output = undefined;
    if (out) {
      try {
        await out.end();
      } catch {
        await out.close().catch(() => undefined);
      }
    }
  }
}
