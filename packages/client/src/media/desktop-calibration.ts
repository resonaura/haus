/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { MEDIA_API_PATHS, type CalibrationSessionSnapshot } from '@haus/core/media';

type HubRequester = (
  method: 'GET' | 'POST' | 'PATCH',
  path: string,
  body?: Record<string, unknown>,
) => Promise<unknown>;

function buildLogChirp(
  spec: CalibrationSessionSnapshot['chirpSpec'],
  sampleRate: number,
): Float32Array {
  const total = Math.max(64, Math.round((sampleRate * spec.durationMs) / 1000));
  const out = new Float32Array(total);
  const f1 = spec.startHz || 250;
  const f2 = Math.min(sampleRate * 0.42, spec.endHz || 4500);
  const T = total / sampleRate;
  const k = Math.log(f2 / f1);
  for (let n = 0; n < total; n++) {
    const t = n / sampleRate;
    const phase = (2 * Math.PI * f1 * T * (Math.exp((k * t) / T) - 1)) / k;
    const hann = 0.5 * (1 - Math.cos((2 * Math.PI * n) / Math.max(1, total - 1)));
    out[n] = Math.sin(phase) * hann * (spec.amplitudeLinear || 0.125);
  }
  return out;
}

function measureLocalArrival(
  ref: Float32Array,
  captured: Float32Array,
  startSamplePos: number,
  sampleRate: number,
  processingControlled: boolean,
) {
  let clipped = 0;
  for (let i = 0; i < captured.length; i++) if (Math.abs(captured[i]!) >= 0.985) clipped += 1;
  if (clipped / Math.max(1, captured.length) > 0.002) {
    return {
      valid: false,
      delayMs: 0,
      delaySamples: 0,
      snrDb: 0,
      confidence: 0,
      clipped: true,
      directPathSelected: false,
      sampleRate,
      clockDomain: 'desktop-audio-context',
      rejectionReason: 'microphone_clipping',
    };
  }
  let refE = 0;
  for (let i = 0; i < ref.length; i++) refE += ref[i]! * ref[i]!;
  const maxLag = Math.max(0, captured.length - ref.length);
  let bestLag = 0;
  let bestCorr = -1;
  let sumSq = 0;
  let count = 0;
  for (let lag = 0; lag <= maxLag; lag += 4) {
    let dot = 0;
    let segE = 0;
    for (let i = 0; i < ref.length; i += 2) {
      const y = captured[lag + i]!;
      dot += ref[i]! * y;
      segE += y * y;
    }
    const corr = dot / Math.sqrt(Math.max(1e-12, refE * 0.5 * segE));
    sumSq += corr * corr;
    count += 1;
    if (corr > bestCorr) {
      bestCorr = corr;
      bestLag = lag;
    }
  }
  for (let lag = Math.max(0, bestLag - 4); lag <= Math.min(maxLag, bestLag + 4); lag++) {
    let dot = 0;
    let segE = 0;
    for (let i = 0; i < ref.length; i++) {
      const y = captured[lag + i]!;
      dot += ref[i]! * y;
      segE += y * y;
    }
    const corr = dot / Math.sqrt(Math.max(1e-12, refE * segE));
    if (corr > bestCorr) {
      bestCorr = corr;
      bestLag = lag;
    }
  }
  const snrDb =
    20 *
    Math.log10(
      Math.max(1e-6, Math.abs(bestCorr) / Math.max(1e-6, Math.sqrt(sumSq / Math.max(1, count)))),
    );
  const valid = snrDb >= 10 && bestCorr >= 0.18;
  let confidence = valid ? Math.min(0.95, Math.max(0.35, (snrDb - 5) / 25)) : 0;
  if (!processingControlled) confidence = Math.min(confidence, 0.72);
  return {
    valid,
    delayMs: Number(((bestLag / sampleRate) * 1000).toFixed(3)),
    delaySamples: bestLag,
    captureStartSamplePosition: startSamplePos,
    arrivalSamplePosition: startSamplePos + bestLag,
    sampleRate,
    clockDomain: 'desktop-audio-context',
    snrDb: Number(snrDb.toFixed(2)),
    confidence: Number(confidence.toFixed(3)),
    clipped: false,
    directPathSelected: true,
    ...(valid ? {} : { rejectionReason: 'low_snr' }),
  };
}

/**
 * Executes User Journey A ("This Computer Mic") directly inside Electron/desktop browsers:
 * captures continuous raw AudioWorklet PCM from the host microphone, runs ambient & matched-filter
 * speaker arrival measurements locally inside a transient ring buffer (zero audio stored or sent),
 * runs post-apply verification, and guarantees full microphone track teardown on exit or abort.
 */
export async function runDesktopMicCalibration(options: {
  readonly session: CalibrationSessionSnapshot;
  readonly requestHub: HubRequester;
  readonly signal: AbortSignal;
  readonly onUpdate: (snapshot: CalibrationSessionSnapshot) => void;
}): Promise<void> {
  const { session, requestHub, signal, onUpdate } = options;
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
    throw new Error('Desktop microphone capture API is unavailable in this environment.');
  }

  let mediaStream: MediaStream | null = null;
  let audioCtx: AudioContext | null = null;
  let captureNode: AudioNode | null = null;
  const ring = new Float32Array(48_000 * 4);
  let ringWritePos = 0;
  let totalSamples = 0;

  const stopMic = () => {
    try {
      captureNode?.disconnect();
    } catch {
      /* ignore */
    }
    captureNode = null;
    if (mediaStream) {
      for (const track of mediaStream.getTracks()) track.stop();
      mediaStream = null;
    }
    if (audioCtx) {
      void audioCtx.close().catch(() => undefined);
      audioCtx = null;
    }
    ring.fill(0);
  };

  signal.addEventListener('abort', stopMic, { once: true });

  const pushChunk = (chunk: Float32Array) => {
    for (let i = 0; i < chunk.length; i++) {
      ring[ringWritePos % ring.length] = chunk[i]!;
      ringWritePos += 1;
      totalSamples += 1;
    }
  };

  const snapshotRecent = (count: number) => {
    const n = Math.min(count, Math.min(totalSamples, ring.length));
    const out = new Float32Array(n);
    const startSamplePos = ringWritePos - n;
    for (let i = 0; i < n; i++) out[i] = ring[(startSamplePos + i) % ring.length]!;
    return { samples: out, startSamplePos };
  };

  const sleep = (ms: number) =>
    new Promise<void>((resolve, reject) => {
      if (signal.aborted) {
        reject(new Error('calibration_aborted'));
        return;
      }
      const t = setTimeout(resolve, ms);
      signal.addEventListener(
        'abort',
        () => {
          clearTimeout(t);
          reject(new Error('calibration_aborted'));
        },
        { once: true },
      );
    });

  try {
    mediaStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
        channelCount: 1,
      },
      video: false,
    });
    if (signal.aborted) return;

    const track = mediaStream.getAudioTracks()[0];
    const settings = track && typeof track.getSettings === 'function' ? track.getSettings() : {};
    const ec =
      settings.echoCancellation === undefined ? 'unknown' : Boolean(settings.echoCancellation);
    const ns =
      settings.noiseSuppression === undefined ? 'unknown' : Boolean(settings.noiseSuppression);
    const agc =
      settings.autoGainControl === undefined ? 'unknown' : Boolean(settings.autoGainControl);
    const processingControlled = ec === false && ns === false && agc === false;

    const Ctx = globalThis.AudioContext;
    if (!Ctx) throw new Error('AudioContext unavailable for desktop microphone calibration.');
    audioCtx = new Ctx();
    const source = audioCtx.createMediaStreamSource(mediaStream);
    let captureMechanism: 'audio-worklet' | 'script-processor' = 'script-processor';

    if (
      audioCtx.audioWorklet &&
      typeof Blob !== 'undefined' &&
      typeof URL.createObjectURL === 'function'
    ) {
      const code =
        'class P extends AudioWorkletProcessor{process(i){if(i[0]&&i[0][0]){this.port.postMessage(i[0][0].slice(0));}return true;}}registerProcessor("haus-desktop-cal",P);';
      const blobUrl = URL.createObjectURL(new Blob([code], { type: 'application/javascript' }));
      try {
        await audioCtx.audioWorklet.addModule(blobUrl);
        const worklet = new AudioWorkletNode(audioCtx, 'haus-desktop-cal');
        worklet.port.onmessage = (ev: MessageEvent<Float32Array>) => pushChunk(ev.data);
        source.connect(worklet);
        captureNode = worklet;
        captureMechanism = 'audio-worklet';
      } finally {
        URL.revokeObjectURL(blobUrl);
      }
    } else {
      const proc = audioCtx.createScriptProcessor(2048, 1, 1);
      proc.onaudioprocess = (ev) => pushChunk(ev.inputBuffer.getChannelData(0));
      source.connect(proc);
      proc.connect(audioCtx.destination);
      captureNode = proc;
    }

    const sr = audioCtx.sampleRate || 48_000;
    let current = (await requestHub(
      'POST',
      MEDIA_API_PATHS.calibrationConnectMic(session.sessionId),
      {
        micLabel: track?.label || 'Computer Microphone',
        captureMode: 'desktop-mic',
        capabilities: {
          sampleRate: sr,
          channelCount: 1,
          echoCancellation: ec,
          noiseSuppression: ns,
          autoGainControl: agc,
          processingControlled,
          captureMechanism,
        },
      },
    )) as CalibrationSessionSnapshot;
    onUpdate(current);

    await sleep(320);
    const amb = snapshotRecent(Math.round(sr * 0.25)).samples;
    let sq = 0;
    for (let i = 0; i < amb.length; i++) sq += amb[i]! * amb[i]!;
    const rmsDbfs = 20 * Math.log10(Math.max(1e-6, Math.sqrt(sq / Math.max(1, amb.length))));
    current = (await requestHub('POST', MEDIA_API_PATHS.calibrationAmbient(session.sessionId), {
      rmsDbfs: Number(rmsDbfs.toFixed(1)),
      acceptable: rmsDbfs <= -18,
      ...(rmsDbfs > -18 ? { reason: 'Room is noisy; try a quieter moment.' } : {}),
    })) as CalibrationSessionSnapshot;
    onUpdate(current);
    if (!current.ambientNoiseAcceptable) return;

    const ref = buildLogChirp(current.chirpSpec, sr);
    for (let i = 0; i < current.targets.length; i++) {
      const target = current.targets[i]!;
      const trials = Math.min(3, Math.max(1, current.chirpSpec.trialsPerSpeaker));
      for (let tr = 0; tr < trials; tr++) {
        if (signal.aborted) return;
        const startSample = totalSamples;
        await requestHub('POST', MEDIA_API_PATHS.calibrationProbe(session.sessionId), {
          speakerIndex: i,
        });
        await sleep(360);
        const cap = snapshotRecent(Math.max(ref.length + 1024, totalSamples - startSample));
        const measurement = measureLocalArrival(
          ref,
          cap.samples,
          cap.startSamplePos,
          sr,
          processingControlled,
        );
        current = (await requestHub(
          'POST',
          MEDIA_API_PATHS.calibrationMeasurement(session.sessionId),
          {
            endpointId: target.endpointId,
            measurement,
          },
        )) as CalibrationSessionSnapshot;
        onUpdate(current);
        if (current.stage === 'cancelled') return;
      }
    }

    const applied = (await requestHub(
      'POST',
      MEDIA_API_PATHS.calibrationApply(session.sessionId),
      {},
    )) as CalibrationSessionSnapshot;
    onUpdate(applied);

    const verificationArrivals: Array<{ endpointId: string; arrivalMs: number }> = [];
    for (let i = 0; i < applied.targets.length; i++) {
      if (signal.aborted) return;
      const target = applied.targets[i]!;
      const startSample = totalSamples;
      await requestHub('POST', MEDIA_API_PATHS.calibrationProbe(session.sessionId), {
        speakerIndex: i,
      });
      await sleep(360);
      const cap = snapshotRecent(Math.max(ref.length + 1024, totalSamples - startSample));
      const measurement = measureLocalArrival(
        ref,
        cap.samples,
        cap.startSamplePos,
        sr,
        processingControlled,
      );
      if (measurement.valid) {
        verificationArrivals.push({
          endpointId: target.endpointId,
          arrivalMs: measurement.delayMs,
        });
      }
    }

    const finalSnap = (await requestHub(
      'POST',
      MEDIA_API_PATHS.calibrationFinalize(session.sessionId),
      {
        verificationArrivals,
      },
    )) as CalibrationSessionSnapshot;
    onUpdate(finalSnap);
  } finally {
    stopMic();
  }
}
