# Media Protocols, Identity Reconciliation, Security & Licensing

Status: active architecture specification (2026-12-02). Defines protocol capabilities, physical-vs-endpoint identity reconciliation, Starling/bridge provenance, Apple Home speaker integration, security boundaries, and third-party licensing compliance.

## 1. Capability-Driven Protocol Matrix

Every protocol adapter in `@haus/media` declares explicit, runtime-inspected capabilities rather than hardcoded assumptions:

| Protocol Family                         |            Discovery             |     Sender      |      Receiver       |     Live PCM / System Audio      |       URL / File       |      Video       |     Metadata & Art     | Sync Mechanism                    | Grouping                         | Trust & Interoperability Status                                 |
| :-------------------------------------- | :------------------------------: | :-------------: | :-----------------: | :------------------------------: | :--------------------: | :--------------: | :--------------------: | :-------------------------------- | :------------------------------- | :-------------------------------------------------------------- |
| **Native Haus (`haus-native`)**         |   `_haus-media._tcp` / Cluster   |       Yes       |         Yes         |       Lossless PCM + Opus        |          Yes           |   Frame/Stream   |   Full + Diagnostics   | Monotonic + PTS/PTP               | Duplicate, Stereo, 7.1.4, Matrix | **Production** (AES-256-GCM authenticated)                      |
| **AirPlay 1 (`airplay1` / RAOP)**       |           `_raop._tcp`           |       Yes       |         Yes         |          ALAC / PCM RTP          |       Via stream       |        No        |    DMAP + JPEG/PNG     | RTP + NTP                         | Multi-target sender              | **Open Interoperability**                                       |
| **AirPlay 2 (`airplay2`)**              |         `_airplay._tcp`          |       Yes       |         Yes         |       Buffered + Realtime        |          Yes           |   Receiver-dep   |  Binary plist / DMAP   | PTP (`nqptp` 319/320)             | Native AP2 + Haus Graph          | **Open Interoperability** (HomeKit pairing)                     |
| **Google Cast (`cast`)**                |        `_googlecast._tcp`        |       Yes       |      Dev-Cert       |      Live HTTP/WebRTC/Opus       | Default Media Receiver |       Yes        |   Cast Media Status    | Cast Multizone / Delay comp       | Cast Groups + Haus Graph         | Sender: **Open Interop**; Receiver: **Experimental (Dev Cert)** |
| **FCast (`fcast`)**                     |      `_fcast._tcp` (46899)       |       Yes       |         Yes         |    Live HTTP/WebSocket stream    |   DASH/HLS/MP4/Audio   |       Yes        |  JSON Metadata v2/v3   | Receiver playback clock + offset  | Haus Graph                       | **Production Open Protocol** (GPL/MIT clean)                    |
| **DLNA / UPnP AV (`dlna`)**             |      SSDP `MediaRenderer:1`      |       Yes       |         Yes         |    Chunked WAV/FLAC/MP3 HTTP     |   HTTP Media Server    |   Renderer-dep   |     DIDL-Lite XML      | Measured latency + delay comp     | Haus Graph                       | **Production Open Interoperability**                            |
| **Physical Audio (`physical`)**         | OS Device Enum (`miniaudio`/HAL) |     Capture     |      Playback       | Direct float32/int24/bit-perfect |   Decoded in-process   |       N/A        |    Via Haus Session    | Hardware sample clock             | All modes + Crossovers           | **Production** (`--test-null` isolated check)                   |
| **Bluetooth (`bluetooth`)**             |    BlueZ / CoreBluetooth / OS    |     OS Sink     |   BlueZ A2DP Sink   |     SBC/AAC/aptX (OS stack)      |        Decoded         |        No        |         AVRCP          | Measured delay comp (~150–250 ms) | Duplicate (music profile)        | **Platform-Permitted**                                          |
| **Sonos / HA `media_player`**           |        HA / `_sonos._tcp`        | Via HA / Stream |    Native device    |  Live stream URI + HA controls   |          Yes           |   TV-dependent   | Authoritative HA state | Native `join` + Haus delay comp   | Native + Haus Graph              | **Production** (authoritative HA entity)                        |
| **Camera Talkback (`camera-talkback`)** |       Haus Camera Registry       |    Talkback     | Mic source (opt-in) | Opus/AAC/PCMU via `@haus/media`  |        Announce        | Paired w/ Camera | Caller / Room identity | Low-latency adaptive jitter       | Intercom / Redirected Hub        | **Production** (reuses `@haus/media` + Kitsune)                 |

## 2. Physical Device vs Protocol Endpoint Reconciliation

A single television, speaker, or Hub commonly advertises 2–5 protocols simultaneously. `@haus/core/media` reconciles observations into `PhysicalMediaDevice` records owning `1..N` `MediaProtocolEndpoint` paths:

1. **Authoritative Anchors (Confidence `1.0`):**
   - Existing Haus `IdentityRegistry` / HA `device_id` and `entity_id` (`media_player.*`, `remote.*`, `camera.*`).
   - Explicit user-confirmed manual link or unlink rules (always override heuristics; unlinking pins devices apart).
2. **Strong Cryptographic / Hardware Identifiers (Confidence `0.90–0.98`):**
   - Cast `id` (UUID) matched against HA Cast config entry `uuid`.
   - AirPlay `deviceid` (MAC) / `pi` / `psi` matched against HomeKit `hap:` pairing ID or verified NIC MAC (`normalizeMac`, excluding locally administered/randomized and known bridge MACs).
   - UPnP `UDN` (`uuid:...`) matched against SSDP/DLNA device registry identifiers.
3. **Starling Home Hub & Bridge Provenance Rules:**
   - Starling Home Hub exports Google Nest speakers/displays to Apple ecosystems via `_airplay._tcp` and `_raop._tcp` from the Starling appliance's IP/NIC while assigning each Nest device a distinct virtual AirPlay `deviceid` and model metadata (`Google Nest Audio`, `Nest Hub`, etc.).
   - **Invariant 1:** Never use a bridge's IP address or bridge host MAC to merge exported endpoints—doing so would collapse every Nest speaker in the house into one device.
   - **Invariant 2:** Detect bridge provenance (`Starling`, `Homebridge`, `AirConnect`, `MatterAggregator`) via TXT/server signatures (`manufacturer=Starling`, shared host IP exposing multiple distinct `deviceid` records with non-Apple Nest/Chromecast models). Attach a Starling AirPlay endpoint as an alternate `airplay2` access path on the target Cast `PhysicalMediaDevice` _only_ when corroborated by exact virtual-ID mapping, unique device serial/UDN, or user confirmation; otherwise keep distinct per-endpoint identities without cross-device merging.
   - **Automatic Protocol Selection:** For a Nest device reachable via both native `cast` and Starling `airplay2`, Haus prefers native `cast` for URL playback and native Cast groups, `airplay2` when joining an Apple PTP multiroom group, and `haus-native` when targeting Haus Hubs.
4. **Forbidden Merge Signals:** Display name (`Living Room`), IPv4/IPv6 address alone, `.local` hostname alone, or approximate manufacturer/model strings _never_ merge two devices.

## 3. Apple Home Media Accessories & AirPlay 2 Receiver Customization

- **AirPlay Receiver Categories:** Apple clients (`iOS`, `macOS`) select picker glyphs from `_airplay._tcp` `model` and `flags`/`features` bits—not arbitrary PNG uploads. Haus exposes honest receiver categories (`speaker` → audio accessory profile, `receiver` → AV receiver profile, `tv` → television profile, `soundbar`, `generic`), while keeping the richer custom Haus squircle icon independent inside `@haus/ui`. Haus never impersonates certified Apple hardware serials or MFi tokens.
- **Apple Home Onboarding:** Unlike bridged HAP switches/lights (`_hap._tcp` port `51826`), Apple Home onboards AirPlay 2 speakers via `_airplay._tcp` with `SupportsHKPairingAndAccessControl` (feature bit 46), `SupportsPTP` (bit 41, UDP 319/320), `SupportsBufferedAudio` (bit 40), and transient/HomeKit SRP pairing on the AirPlay control port. `@haus/homekit` and `@haus/media` preserve persistent Ed25519/SRP accessory identity (`username`, `setupId`, `pin`, paired controller public keys) across Hub restarts and Hub renames, and never substitute fake HAP switches or lightbulbs for media receivers.

## 4. Google Cast Trust & Open Screen Interoperability

- Stock Chrome and Android senders enforce `com.google.cast.tp.deviceauth` (`AuthChallenge` signed by a Google Cast Root CA hardware certificate checked against Google CRLs).
- Per Section 8.3 & 19, Haus implements `CASTV2` sender interoperability for certified Chromecast/Nest/TV targets and an Open Screen-compatible receiver mode using locally generated self-signed developer CA certificates, explicitly labeled **`Experimental (Developer Certificate)`** in UI and capability reports. For zero-friction open casting without proprietary root CAs, Haus Hubs simultaneously run **FCast (`_fcast._tcp`, port 46899)**, **DLNA `MediaRenderer`**, and **Native Haus Transport**.

## 5. Security, Privacy & Third-Party Licensing

- **Security:** Public receiver access is **disabled by default** (`home-members-only` / `paired-pin`). Discovery packets, SSDP XML (`MAX_XML_BYTES = 128 KiB`, entity-expansion/XXE-free parser, private-LAN SSRF guard), DIDL metadata, artwork URLs, and FCast URLs are treated as untrusted input. Remote media streams run strictly over authenticated AES-256-GCM / TLS sessions with replay-window sequence checks; raw AirPlay/Cast/DLNA/RTSP/PCM ports are never exposed to the public internet. Microphone capture (Intercom / acoustic calibration) requires explicit user action + per-user authorization and displays an unhideable active-mic indicator.
- **Licensing (`GPL-3.0-or-later` compatible):**
  - `miniaudio` v0.11.25 (`MIT-0`, `THIRD_PARTY_NOTICES/miniaudio-MIT-0.txt`) — physical audio output/capture & `--test-null` isolated verification.
  - `@homebridge/ciao` (`Apache-2.0`) & `@homebridge/hap-nodejs` (`Apache-2.0`) — mDNS/DNS-SD and HAP pairing primitives.
  - FFmpeg (`@haus/media` external binary via `MediaRuntime`) — container demux/transcode fallback.
  - All new `@haus/core`, `@haus/media`, `@haus/ha`, `@haus/ui`, and `@haus/hub` media modules, DSP biquads, VBAP/Ambisonics spatial renderer, clock sync, FCast/DLNA/Haus transports, and OS virtual driver sources are clean-room authored in Haus under `GPL-3.0-or-later`. Zero proprietary keys, extracted Cast certs, MFi blobs, or Dolby Atmos commercial decoders are bundled.
