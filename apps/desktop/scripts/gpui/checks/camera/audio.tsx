/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { useCallback, useEffect, useRef, useState } from 'react';
import { App, InProcessBackend, liveRendererAsTest } from '@kgx/react/automation';
import { MeasuredMediaRuntime } from '../../../../../../packages/media/test/support/timing.js';
import { openAudioOutput, type PcmOutput } from '@haus/media/audio';
import {
  CameraMediaStage,
  CameraToolbar,
  CameraVideo,
  cameraStageMediaStyle,
  useCameraAudio,
} from '@haus/ui/components';
import type { HostVideoFramePlayback } from '@kgx/host';
import { KgxButton, KgxUiProvider, Row, Stack } from '@kgx/ui';
import { HAUS_CONTENT_HOST } from '@haus/ui/gpui';
import { pct, px } from '@kgx/ir';
import { HostCameraStreams } from '@haus/host/camera/streams';
import { GpuiWindow } from '../../../../src/gpui/window.js';
import { camera, makeCameraVideo, openCameraFixture } from '../../fixture.js';

const input = process.argv[2] ?? (await makeCameraVideo({ audio: true }));
const output = process.argv[3] ?? '/tmp/haus-camera-p39-native';
await mkdir(output, { recursive: true });
const eventId = '00000000-0000-0000-0000-000000000039';
const recordingBytes = Buffer.concat(
  await Promise.all(
    Array.from({ length: 6 }, (_, i) =>
      readFile(join(input, `segment-${String(i).padStart(3, '0')}.ts`)),
    ),
  ),
);
const fixture = await openCameraFixture(input, {
  native: true,
  retentionAllowed: true,
  recording: { id: eventId, bytes: recordingBytes },
});
const players: PcmOutput[] = [];
const telemetry: { player: number; data: Readonly<Record<string, unknown>> }[] = [];
const clockErrors: number[] = [];
const presentations: number[] = [];
let active = 0,
  maximumActive = 0,
  frames = 0,
  failure = false;
const measured = new MeasuredMediaRuntime();
const streams = new HostCameraStreams(measured, fixture.viewer, async (runtime, signal, mode) => {
  const index = players.length;
  const player = await openAudioOutput(runtime, signal, {
    ...mode,
    synthetic: true,
    onTelemetry: (data) => telemetry.push({ player: index, data }),
  });
  players.push(player);
  active++;
  maximumActive = Math.max(active, maximumActive);
  void player.closed.then(() => {
    active--;
  });
  return player;
});
const window = new GpuiWindow(
  { title: 'Haus · Native camera audio fixture', width: 760, height: 520 },
  () => undefined,
);
let model = { recording: false, muted: false, ready: false, playing: true, seconds: 0 };
function Fixture() {
  useEffect(() => {
    const lifetime = new AbortController();
    streams.hold(fixture.url, camera, lifetime.signal);
    return () => lifetime.abort();
  }, []);
  const [recording, setRecording] = useState(false),
    [playing, setPlaying] = useState(true),
    [ready, setReady] = useState(false);
  const [seek, setSeek] = useState(0),
    [revision, setRevision] = useState(0);
  const position = useRef(0);
  const audio = useCameraAudio({ sourceKey: recording ? `${eventId}:${revision}` : camera });
  model = { recording, muted: audio.muted, ready, playing, seconds: position.current };
  const source = useCallback(
    (signal: AbortSignal, playback?: HostVideoFramePlayback) =>
      recording
        ? streams.openRecording(fixture.url, eventId, signal, {
            original: true,
            startSeconds: seek,
            audio: playback?.audio,
          })
        : streams.open(fixture.url, camera, signal, undefined, playback?.audio),
    [recording, seek, revision],
  );
  return (
    <Stack gapPx={8} style={{ layout: { width: pct(100), height: pct(100) } }}>
      <CameraMediaStage
        ready={ready}
        loading={!ready}
        retainFrame
        fill
        ambilight
        style={{ layout: { position: 'relative', width: pct(100), height: px(420) } }}
      >
        <CameraVideo
          id="audio-picture"
          mode={recording ? 'recording' : 'live'}
          frameSource={source}
          autoPlay={playing}
          muted={audio.muted}
          onAudioState={audio.onAudioState}
          fill
          ambilight
          style={cameraStageMediaStyle}
          onPlaying={() => setReady(true)}
          onLoadedData={() => setReady(true)}
          onTimeUpdate={(event) => {
            frames++;
            presentations.push(performance.now());
            const clock = players.at(-1)?.clock;
            if (clock) clockErrors.push(Math.abs(event.currentTime - clock.time));
            position.current = event.currentTime;
            model.seconds = event.currentTime;
          }}
          onError={() => {
            failure = true;
          }}
        />
      </CameraMediaStage>
      <Row gapPx={8}>
        <CameraToolbar
          fill
          onToggleFill={() => undefined}
          {...audio.toolbar}
          playing={playing}
          onTogglePlay={
            recording
              ? () => {
                  if (!playing) {
                    setSeek(position.current);
                    setRevision((previous) => previous + 1);
                  }
                  setPlaying((previous) => !previous);
                }
              : undefined
          }
        />
        <KgxButton
          id="audio-source"
          onPress={() => {
            setRecording((previous) => !previous);
            setSeek(0);
            setRevision((previous) => previous + 1);
            setPlaying(true);
            setReady(false);
          }}
        >
          Switch source
        </KgxButton>
        <KgxButton
          id="audio-seek-preview"
          onPress={() => {
            setSeek(position.current + 0.5);
            setRevision((previous) => previous + 1);
            setReady(false);
          }}
        >
          Seek while paused
        </KgxButton>
      </Row>
    </Stack>
  );
}
window.mount(
  <KgxUiProvider mode="dark" contentHost={HAUS_CONTENT_HOST}>
    <Fixture />
  </KgxUiProvider>,
);
const app = new App(new InProcessBackend(liveRendererAsTest(window.renderer)));
async function until(check: () => boolean, message: string) {
  const deadline = performance.now() + 12000;
  while (!check()) {
    assert(!failure, 'The audio fixture lost its video source');
    assert(performance.now() < deadline, message);
    await delay(20);
  }
}
const audible = (index: number) =>
  telemetry.some(
    (event) =>
      event.player === index &&
      typeof event.data.outputPeak === 'number' &&
      event.data.outputPeak > 0.005,
  );
/** How much of the clock updates came with sound. */
const share = (clocks: readonly (typeof telemetry)[number][]) =>
  clocks.filter((event) => typeof event.data.inputPeak === 'number' && event.data.inputPeak > 0.005)
    .length / Math.max(1, clocks.length);
let measuredFps = 0;
let recordingFps = 0;
let liveP95Gap = 0;
let liveMinimumGap = 0;
/** A shared machine can hold up one window; a fault of our own comes back in every one. */
async function steadily(windows: number, measure: () => Promise<void>) {
  for (let left = windows - 1; ; left--) {
    try {
      return await measure();
    } catch (error) {
      if (left === 0 || failure) throw error;
      console.log(`Measuring again: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}
async function liveCadence() {
  const first = frames,
    firstPresentation = presentations.length,
    at = performance.now(),
    firstClock = telemetry.length;
  await delay(1800);
  measuredFps = ((frames - first) * 1000) / (performance.now() - at);
  assert(measuredFps >= 24, `Synchronized 720p30 fell to ${measuredFps.toFixed(1)} fps`);
  const times = presentations.slice(firstPresentation);
  const gaps = times
    .slice(1)
    .map((time, i) => time - times[i]!)
    .sort((a, b) => a - b);
  assert(gaps.length >= 35, 'Too few steady pictures to verify cadence');
  liveMinimumGap = gaps[0]!;
  liveP95Gap = gaps[Math.floor((gaps.length - 1) * 0.95)]!;
  assert(
    liveMinimumGap >= 10,
    `Live pictures arrived in a burst (${liveMinimumGap.toFixed(1)} ms)`,
  );
  assert(liveP95Gap <= 55, `Live picture cadence was unstable (p95 ${liveP95Gap.toFixed(1)} ms)`);
  const clocks = telemetry.slice(firstClock).filter((event) => event.data.type === 'clock');
  assert(clocks.length >= 50, `Native output lost its clock updates: ${clocks.length} in 1.8 s`);
  const sounding = share(clocks);
  assert(sounding > 0.9, `Live PCM had repeated gaps: sound in ${Math.round(sounding * 100)} %`);
}
async function recordingCadence() {
  const first = frames,
    at = performance.now();
  await delay(1500);
  recordingFps = ((frames - first) * 1000) / (performance.now() - at);
  assert(recordingFps >= 24, `Recording audio reduced 720p30 to ${recordingFps.toFixed(1)} fps`);
}
try {
  await until(() => model.ready && audible(0), 'Live audio did not reach the native output');
  await steadily(6, liveCadence);
  const opened = players.length,
    cursor = telemetry.length;
  await app.getByTestId('camera-mute-toggle').click();
  await until(
    () =>
      model.muted &&
      telemetry
        .slice(cursor)
        .some(
          (event) =>
            event.data.outputPeak === 0 &&
            typeof event.data.inputPeak === 'number' &&
            event.data.inputPeak > 0.005,
        ),
    'Mute did not reach the queued native output',
  );
  assert.equal(players.length, opened, 'Mute reopened decoding');
  await app.getByTestId('camera-mute-toggle').click();
  await app.getByTestId('audio-source').click();
  await until(
    () => model.recording && model.ready && players.length >= 2 && audible(1),
    'Recording audio did not start',
  );
  assert.equal(active, 1, 'Live audio remained active beneath recording playback');
  await steadily(2, recordingCadence);
  window.renderer.captureScreenshot(join(output, 'recording.png'));
  await delay(250);
  await app.getByTestId('camera-toolbar-play').click();
  await until(() => !model.playing && active === 0, 'Pause left native audio active');
  let paused = model.seconds;
  const pausedFrames = frames;
  await delay(150);
  assert.equal(frames, pausedFrames, 'Paused video advanced');
  const previewPlayers = players.length;
  await app.getByTestId('audio-seek-preview').click();
  await until(() => model.ready && model.seconds > paused + 0.4, 'Paused seek lost its preview');
  paused = model.seconds;
  await delay(100);
  assert.equal(active, 0, 'Paused seek started an audio device');
  assert.equal(players.length, previewPlayers, 'Paused seek unnecessarily initialized audio');
  await app.getByTestId('camera-toolbar-play').click();
  await until(() => players.length >= 3 && audible(2), 'Resume did not restore recording audio');
  assert(
    (players[2]?.clock?.time ?? 0) >= paused - 0.08,
    'Recording audio resumed from the beginning',
  );
  await app.getByTestId('audio-source').click();
  await until(
    () => !model.recording && model.ready && players.length >= 4 && audible(3),
    'Return to live lost audio',
  );
  assert.equal(maximumActive, 1, 'Two output device owners overlapped');
  assert(
    clockErrors.length >= 60 && Math.max(...clockErrors) < 0.14,
    'Native pictures drifted from audio',
  );
  window.renderer.captureScreenshot(join(output, 'live.png'));
} catch (error) {
  console.error(
    JSON.stringify({
      presented: frames,
      position: model.seconds,
      videoFirst: measured.decoded[0],
      videoLast: measured.decoded.at(-1),
      videoCount: measured.decoded.length,
      audioFirst: measured.audio[0],
      audioLast: measured.audio.at(-1),
      audioCount: measured.audio.length,
      clockFirst: telemetry.find((event) => event.data.type === 'clock')?.data,
      clockLast: telemetry.findLast((event) => event.data.type === 'clock')?.data,
    }),
  );
  console.error(error instanceof Error ? error.stack : 'Native audio fixture failed');
  throw error;
} finally {
  console.log('Stopping native audio fixture window.');
  await window.close();
  console.log('Releasing native audio fixture streams.');
  await streams.close();
  console.log('Closing native audio fixture server.');
  await fixture.close();
}
await until(() => active === 0, 'Closing left an audio device active');
assert.equal(fixture.remainingOwners(), 0);
assert.equal(fixture.releasedLeases(), fixture.activeLeasesTaken());
assert.equal(fixture.activeLeasesTaken(), 1, 'History replaced the retained warm owner');
console.log(
  `PASS native live/recording audio, real mute, silent paused seek, pause/resume timestamps, rapid return-to-live, single output owner, closed devices/leases; 720p30 live ${measuredFps.toFixed(1)}, recording ${recordingFps.toFixed(1)} fps; live interval minimum ${liveMinimumGap.toFixed(1)}, p95 ${liveP95Gap.toFixed(1)} ms; A/V maximum ${Math.round(Math.max(...clockErrors) * 1000)} ms. ${output}`,
);
process.exit(0);
