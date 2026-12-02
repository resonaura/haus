# Desktop camera playback

`@haus/ui` owns `CameraVideo`, the underlying `VideoSurface`, DOM/native video leaves, fit/fill and playback defaults. Electron supplies its browser media elements and existing WebRTC/HLS negotiation. GPUIX supplies an abortable frame source. Layout and Home snapshot updates do not select a decoder resolution or reopen a camera.

`@haus/media` owns process invocation, demuxing, decoding, transport profiles and frame buffering. Desktop and Hub composition roots inject `MediaRuntime`. No camera credentials or original RTSP URLs enter UI state.

## Native live transport

```mermaid
flowchart LR
  Camera --> Owner[Existing NVR camera owner]
  Owner --> RTSP[Local RTSP relay]
  RTSP --> Copy[MPEG-TS packet copy]
  Copy --> Hub[Authenticated Hub response]
  Hub --> Local[Desktop loopback relay]
  Local --> Decode[Native decoder]
  Decode --> Timing[Bounded video/PCM scheduling]
  Timing --> UI[CameraVideo / GPUI texture]
  Timing --> Audio[Native audio output clock]
```

The warm response advertises `nativeStreamPath: /api/cameras/<id>/live.ts` when NVR sessions are available. The desktop supplies its own warm owner inside the native credential boundary. The authenticated Hub endpoint only reads an existing unexpired lease; it never acquires another owner. Its signed request to `/v1/cameras/sessions/<session>/live` is checked again against that owner on the worker. Revocation, expiry, disconnect and shutdown stop the reader.

The worker reads its existing loopback RTSP relay and copies compressed video/audio packets into a continuous MPEG-TS response. This avoids HLS segment completion and playlist buffering. Video is not re-encoded or resized. FFmpeg's [stream copy](https://ffmpeg.org/ffmpeg.html#Streamcopy) retains compressed packets; the [MPEG-TS muxer](https://ffmpeg.org/ffmpeg-formats.html#mpegts-1) provides a continuous container.

At most four media responses are admitted per worker, shared with recording downloads. A stalled response times out after ten seconds; input RTSP reads have an eight-second timeout. The desktop has a header deadline without a twenty-second body deadline. Client cancellation propagates through both HTTP relays to the remux process.

An older Hub omits the capability. An older worker may return 404/405/501 despite the Hub advertising it. Those cases use the existing authenticated HLS relay. Other transport failures are errors, not evidence that a feature is unsupported. HLS starts from the newest segment.

## Resolution and cadence

Native decoding preserves source dimensions and frame cadence by default; the former 960×540/24 fps camera profile is removed. FFmpeg requests automatic hardware decoding and can fall back to software. Uncompressed BGRA BMP framing carries dimensions without an extra probe session or lossy image encoding. A `vflip` view compensates for BMP's bottom-up storage, so the UI receives top-down BGRA and skips channel swizzling.

Decoded frames are validated before allocation, with a 4096-pixel dimension bound and an 8,847,360-pixel area bound. Video-only live reading drains independently of UI presentation and retains one complete pending frame. With audio, an ordered reader follows the output device clock; late pictures are discarded and early pictures wait. Selecting the newest picture before waiting for audio would repeatedly skip intervening frames. No arbitrary compressed packets are dropped. Recordings preserve source timing. First-frame and subsequent-frame watchdogs are twenty and eight seconds.

The GPU surface still receives CPU pixel buffers. This implementation is not a zero-copy decoder-to-Metal/DMABUF path. Hardware-decoder selection on each OS, production camera latency and physical audio synchronization require hardware verification.

## Isolated verification

`packages/media/test/pipeline/video.test.ts` exercises actual FFmpeg dimensions, cadence, orientation and cancellation plus bounded latest-frame delivery. `packages/media/test/stream/continuous.test.ts`, with `HAUS_CAMERA_MEDIA_BIN` set, tests the real native RTSP relay through MPEG-TS and original-size decoding. Hub tests cover signed access, owner rejection and revocation; desktop tests cover capability negotiation, fallback and release ordering.

`check:gpui:camera-modal <fixture-directory> <capture-directory> --native` renders an isolated moving 1280×720/30 fps source while replacing Home snapshots every 140 ms. It measures steady uploads and inter-frame gaps before taking screenshots. Screenshot capture is synchronous and must not be counted as normal live frame pacing. Upload counts do not independently prove display presentation or end-to-end camera latency.

## Shared camera presentation

`CameraMediaStage`, `HausSpinner`, toolbar, floating settings, recording/light/HomeKit sections and `CameraFilmstrip` belong to `@haus/ui`. Electron and GPUIX provide state, authenticated media and commands. The old Electron filmstrip layout/motion/clock/painter now live in the toolkit; DOM and native leaves share them. Only visible thumbnails decode, with four concurrent jobs and a bounded working set. The native poster and strip reuse a 64-entry/12 MiB encoded-thumbnail cache.

`CameraVideo` and `CameraStill` use `MediaComposition`: measured container/source dimensions produce one centred contain frame and a uniform scale for Fill. Layout measurements exclude visual transforms. Changing Fill animates that scale; discovering new dimensions applies the correct geometry immediately. A source handoff fades a frozen picture over the incoming picture, without another scale animation or a second decoder. The native handoff keeps one copied frame for 220 ms and releases it independently of pause/resume. Each snapshot has a separate layer generation, so a rapid subsequent source change replaces an in-flight fade. Source resolution and cadence do not depend on viewer dimensions.

Ambilight samples the existing picture into a 64×36 texture at most eight times per second (once per second with reduced motion), with no duplicate decoder or GPU readback. The shared gradient begins fading immediately outside the actual contain frame and darkens toward the viewport edge. Its four stops are preserved by both renderers. Fill fades the ambient layer out without unmounting it. Loading blurs the retained picture/snapshot beneath the spinner. The DOM observer sleeps when paused, hidden or without a ready picture; native sampling follows delivered frames. Encoded image load events report intrinsic dimensions once per decoded image, so still images follow the same geometry.

Recording calendar days use the shared calendar's circular variant; its surface matches the floating settings panel. Filmstrip hosts report which edges contain offscreen clips, while the shared component draws the corresponding side shadows. This edge reporting does not move thumbnails or add a per-frame React update.

Popovers and timeline fill use a local `BackdropMaterial`; the timeline gradient is painted over that backdrop. No progressive blur covers the bottom of the video. Reduced motion skips motion, and reduced transparency uses opaque material fallbacks. Closing settings disables pointer input while its exit finishes; the DOM adapter also marks the retained subtree inert and hidden from accessibility.

Recordings carry actual presentation timestamps from `showinfo=checksum=0`; checksums and pixel statistics are unnecessary. Pausing releases decoding but retains the last GPU picture. Resuming starts at its last media timestamp. A paused seek decodes one new picture and closes again. The strip follows the media clock through compositor translation and sleeps when static; native fast scrubbing commits a seek after the gesture settles instead of reopening a decoder for every intermediate position.

## Incoming audio

`@haus/media` demuxes video and optional audio once. FFmpeg tee separates BGRA pictures from 48 kHz stereo float PCM; `showinfo` and `ashowinfo` supply separate timestamp metadata. Resampling precedes audio metadata, including 44.1 kHz inputs. The first video timestamp and requested seek establish one media origin. Missing tracks preserve video and report `missing`; output-device or decoding failures report `unavailable` without stopping pictures.

`haus-media-output` uses pinned miniaudio 0.11.25 under MIT-0, with a fixed 12,000-frame SPSC ring and a callback that performs no allocation or locking. Timestamped PCM and mute/volume use separate pipes. The device sample clock schedules pictures; queued audio cannot delay mute. Initial gaps are silent, EOF drains and cancellation releases the device. Output watchdogs detect initialization and clock failure. Production selects CoreAudio, Windows WASAPI/DirectSound/WinMM or Linux PulseAudio/ALSA/JACK; the null backend requires an explicit fixture option.

`HostVideoFramePlayback` passes audio controls and capability changes without reopening a frame source when mute changes. `useCameraAudio` owns shared mute intent and truthful toolbar labels. A paused seek omits this audio port and initializes no output device. Electron retains native browser audio and normalized volume. Desktop build composition stages the helper and complete license; `MediaRuntime` resolves packaged resources, executable siblings, development builds or an explicit override.

The native isolated fixture verifies original 720p30 live/recording playback, PCM continuity, output-clock alignment, mute without restart, silent paused seek, timestamp resume, rapid return-to-live and single ownership/cleanup. Synthetic output proves protocol and scheduling; it does not prove speaker audibility or physical end-to-end lip sync.

## Talkback

`CameraTalkPort` and `CameraTalkControl` define one cancellable UI session. The browser adapter owns `getUserMedia`, browser echo cancellation, Opus recording and its meter. The GPUIX adapter asks `@haus/media/audio` to capture the default AVFoundation/PulseAudio input and encode mono Opus/WebM at 32 kbit/s. Its filters are not acoustic echo cancellation. Native capture does not require WebRTC.

The authenticated helper owns one bounded upload. Capture starts supplying the WebM header before awaiting acceptance; the UI remains connecting until acceptance. Chunks, queued browser bytes and helper buffering are bounded. Cancellation, transport/capture failure, visibility loss and unmount stop the microphone and upload. Native focus is checked every 100 ms through `isWindowActive`; all sessions have a 54-second capture limit. Unsupported native hosts do not expose a talk port.

Physical microphone permissions, camera talk protocols and OS input-device availability require hardware verification.
