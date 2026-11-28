/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { CameraTalkSession, CameraTalkTransport } from '../controls/camera/talk.js';

/** Browser capture adapter. Never plays microphone audio through local speakers. */
export async function openBrowserTalk(
  transport: CameraTalkTransport,
  signal: AbortSignal,
): Promise<CameraTalkSession> {
  signal.throwIfAborted();
  if (
    !navigator.mediaDevices?.getUserMedia ||
    typeof MediaRecorder === 'undefined' ||
    !MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
  )
    throw new Error('Opus microphone capture is unavailable.');
  const input = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true },
    video: false,
  });
  if (signal.aborted) {
    input.getTracks().forEach((track) => track.stop());
    signal.throwIfAborted();
  }
  let finish!: () => void, fail!: (reason: unknown) => void;
  const closed = new Promise<void>((resolve, reject) => {
    finish = resolve;
    fail = reject;
  });
  // The controller receives this promise after the upload handshake finishes.
  void closed.catch(() => undefined);
  let recorder: MediaRecorder | undefined, audio: AudioContext | undefined;
  let stopped = false,
    queued = 0,
    queue = Promise.resolve();
  const stop = () => {
    if (stopped) return;
    stopped = true;
    signal.removeEventListener('abort', stop);
    document.removeEventListener('visibilitychange', hidden);
    window.removeEventListener('blur', stop);
    if (recorder?.state === 'recording') recorder.stop();
    input.getTracks().forEach((track) => track.stop());
    if (audio) void audio.close().catch(fail);
    void Promise.resolve(transport.stop()).then(finish, fail);
  };
  const hidden = () => {
    if (document.visibilityState !== 'visible') stop();
  };
  signal.addEventListener('abort', stop, { once: true });
  document.addEventListener('visibilitychange', hidden);
  window.addEventListener('blur', stop);
  try {
    audio = new AudioContext();
    const source = audio.createMediaStreamSource(input),
      analyser = audio.createAnalyser();
    analyser.fftSize = 256;
    const silent = audio.createGain();
    silent.gain.value = 0;
    source.connect(analyser);
    analyser.connect(silent);
    silent.connect(audio.destination);
    await audio.resume();
    signal.throwIfAborted();
    if (stopped) throw new Error('Talkback was interrupted.');
    recorder = new MediaRecorder(input, {
      mimeType: 'audio/webm;codecs=opus',
      audioBitsPerSecond: 32000,
    });
    const failAndStop = (reason: unknown) => {
      fail(reason);
      stop();
    };
    recorder.onerror = () => failAndStop(new Error('Microphone capture stopped.'));
    input.getAudioTracks().forEach((track) =>
      track.addEventListener('ended', () => failAndStop(new Error('Microphone disconnected.')), {
        once: true,
      }),
    );
    recorder.ondataavailable = (event) => {
      if (stopped || !event.data.size) return;
      queued += event.data.size;
      if (queued > 256000) {
        failAndStop(new Error('The talkback connection is too slow.'));
        return;
      }
      queue = queue
        .then(async () => {
          if (!stopped) await transport.write(new Uint8Array(await event.data.arrayBuffer()));
          queued -= event.data.size;
        })
        .catch(failAndStop);
    };
    const ready = transport.start();
    recorder.start(100);
    await ready;
    signal.throwIfAborted();
    if (stopped) throw new Error('Talkback was interrupted.');
    const values = new Uint8Array(analyser.fftSize);
    return {
      closed,
      stop,
      level: () => {
        analyser.getByteTimeDomainData(values);
        let sum = 0;
        for (const value of values) sum += ((value - 128) / 128) ** 2;
        return Math.min(1, Math.sqrt(sum / values.length) * 5);
      },
    };
  } catch (reason) {
    stop();
    throw reason;
  }
}
