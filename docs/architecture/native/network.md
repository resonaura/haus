# Native core evidence: network units

Differential and mutation evidence for the network units of `packages/native`. The layout and
the migration status are in [core.md](core.md).

## mDNS evidence

- `haus/net/mdns.hpp` holds the RFC 6762 / 6763 query builder and the response parser for
  untrusted packets. The parser writes into a `Sink`. The embedded record
  (`haus_mdns_service_t`: names of 95 characters, 8 TXT items, 4 addresses) and the host profile
  (`haus/host/mdns.hpp`: whole names, keys and values, runtime limits) run the same code.
- Two fixes:
  - A name that ran off the end of the packet after a compression pointer, without a root label,
    was accepted. It is now malformed, like a name that does so without a pointer.
  - TXT keys are found ignoring ASCII case (RFC 6763 §6.4). Before, a device advertising `CI`
    instead of `ci` was not found by a lookup for `ci`.
- `tests/mdns.cpp` generates responses with every record kind and the faults a hostile sender
  can send: pointer loops and chains, pointers past the end or forward, reserved label types,
  overruns, unrooted names, wrong lengths and counts, flipped bytes and truncation. The C ABI, the
  embedded and host C++ paths and the C11 code with the name fix applied must agree. When the fix
  changes no name, that fixed oracle must equal the C11 parser byte for byte. The host profile
  must keep everything the record keeps, and more.
- 240,000 operations a run (400 seeds): about 20,000 packets parse and 40,000 are refused;
  2,500 are changed by the name fix. 35 of 38 mutants are caught. Two survivors are equivalent:
  a final capacity check in the query builder that its label loop makes unreachable, and a
  question check one byte short, after which the record loop ends with the same result. The
  third was a null check in the TXT wrapper that the span helper already makes; it was removed.
- nano-main does not parse mDNS yet, so its images are unchanged in size.

## HTTP evidence

- `haus/net/http.hpp` formats request heads, parses responses, runs one exchange over any byte
  stream and builds the WLED and Shelly bodies and paths. Buffers are spans: the embedded record
  keeps 4,095 body bytes, and `haus/host/http.hpp` reads responses of any configured size.
- Sockets moved behind the network I/O interface (`haus/platform/net.h`), implemented by
  `platform/posix/net.cpp`. The policy check stays in the portable `haus_net_tcp_connect`, so an
  adapter cannot skip it. `hap`, `mqtt`, `tuya_lan`, `lan_drivers` and `kitsune` keep calling the
  same C functions.
- Two fixes:
  - The status was read with `atoi`. A status such as `4294967496` overflowed `int` and was
    accepted as 200. A status is now refused unless its value is in 100..599.
  - A method, path or content type with CR, LF, spaces or other control characters, or a method
    that is not a token, went into the request head as it was, so it could add headers. Such a
    request is now refused before connecting.
- A refused response leaves the record zeroed, where the C code could leave a status and a body.
  No caller reads the record after a failure.
- `tests/http.cpp` runs the C ABI, the C++ API with embedded and host buffers, and the C11 code
  side by side. Parsing and formatting run on generated inputs, and full requests go over real
  loopback connections. A scripted TLS peer replays responses in chunks, with errors, early ends
  and refused sends. The WLED and Shelly calls go to a loopback server on a thread, over IPv4 and
  IPv6. Socket timeouts are read back from the connections.
- 125,200 operations a run (400 seeds), about 3,000 of them full requests. Of those, 2,700
  statuses would wrap into range in `atoi`, and 480 requests the C code sent with an unsafe head
  are refused. 39 of 44 mutants are caught. One of them, a stream that claims more bytes than it gave, is caught only by the compile-time checks. The other five are equivalent: a byte the terminator overwrites anyway, a length check that 11 bytes cannot reach, a header end that is never a space, a zero-size read that ends the stream either way, and a port-0 check that `connect` repeats.
- The fixtures that link the native library still pass over real sockets: WLED, Shelly,
  HTTP/HTTPS and MQTT/MQTTS in `protocols_e2e`, HAP in `hap_matter_e2e`, and the 12 LAN drivers in
  `integrations_e2e`.

## MQTT evidence

- `haus/net/mqtt.hpp` builds CONNECT, PUBLISH and SUBSCRIBE into spans, reads packets, parses
  PUBLISH and runs the client exchanges over any byte stream. The C record keeps its 1 KiB
  buffers; `haus/host/mqtt.hpp` sends and receives packets of a configured size through the
  same code.
- Fixes:
  - A PUBLISH that came while the client waited for a PUBACK, SUBACK or PINGRESP failed the call
    and was lost. A broker that echoes a QoS 1 publish to a subscribed client may send it before
    the acknowledgement. The client now keeps one such message, acknowledges it and gives it to
    the next poll. One that comes while another is held is dropped, counted in `dropped` and not
    acknowledged.
  - A packet larger than the 1 KiB buffer stayed in the stream, and its payload was read as the
    next packets, which could turn a large retained message into packets the broker never sent.
    Such a packet is now read and discarded. A message whose topic or payload does not fit the
    record is dropped whole and counted; the C code cut payloads over 512 bytes silently.
  - A packet cut short, a length longer than four bytes, a malformed PUBLISH, a NUL in a topic,
    or a PUBLISH at QoS 2 or 3 (the client subscribes at QoS 0 and 1) now closes the connection,
    as MQTT 3.1.1 requires. The C code kept reading a stream that was out of step, and took a
    QoS 2 packet id for payload.
  - Refused before anything is sent: a password without a user name (MQTT-3.1.2-22), a topic
    that is empty or has wildcards, a filter invalid by §4.7.1, a NUL, and a payload length with
    no payload (the C code sent what was on its stack). A CONNECT that does not fit is refused
    before connecting, and a packet id is used only by a packet that is sent.
- The POSIX adapter sends with `MSG_NOSIGNAL` (Linux, lwIP) or sets `SO_NOSIGPIPE` (Darwin), so
  a send to a peer that closed fails instead of raising SIGPIPE in a host process.
- `tests/mqtt.cpp` runs seeded broker sessions on the C ABI, the C++ host session and the C11
  client. A session is a connect and up to ten calls with the broker's bytes for each, replayed
  through a scripted TLS peer in chunks of 1, 1–7 or 4,096 bytes. One in twelve also runs over a
  plain loopback socket to a broker thread and must behave the same. Where the client corrects
  the C code, the session says what it must return and send, and the C client reads the stream
  it would have needed to agree. One session in eight breaks the socket after a random number of
  bytes. Large host sessions carry topics of up to 4,000 bytes and payloads of up to 60,000.
- 9,000 sessions a run (300 seeds): 35,152 calls and 7,696 messages. Of them, 448 also run over
  plain sockets, 4,622 on the host session, 1,026 with send failures and 988 with packet ids
  that wrap past 65,535; 300 more are large host sessions. Corrections counted in a run: 1,058
  CONNECTs refused, 709 invalid topics, 400 invalid filters, 410 NULL payloads, 172 packet ids
  the C code used without sending, 888 messages held through an acknowledgement, 1,703 dropped
  whole and 749 connections ended. A session must also leave no socket open.
- All 55 mutants are caught. Three of them only by the compile-time checks: the length-byte
  count at 127 and 16,383 bytes and the frame size check, which matter only when a packet fills
  the output buffer exactly.
- `protocols_e2e` still passes over MQTT and MQTTS against its loopback broker.

## Declarative driver evidence

- `haus/kitsune/driver.hpp` checks and runs haus.driver.v1 specs over views, so the embedded
  record and a host's strings, which have no size limits of their own, go through the same rules.
  The two calls take the HTTP exchange as a callable; the C ABI passes `haus_http_request`.
- Fixes:
  - A path with a space, a tab or another control character passed validation, though the HTTP
    client refuses to send it. Each call was counted against the quota and then failed (the C11
    HTTP client sent such a path as it was). Validation now refuses these paths.
  - A text field without a terminator made validation, matching and the calls read past it. Such
    a spec is now invalid, and an mDNS name without one matches nothing.
  - A quota window that started at time 0 was reset on every call, so no limit held while the
    clock read 0. A window now starts with its first call.
  - A state value longer than the caller's buffer was cut to fit and reported as read, so a level
    of 100 could come back as 10. The call now fails instead.
- mDNS matching keeps the C runtime's rule: the driver's service anywhere in the name. TXT keys
  match regardless of case, through the mDNS fix (RFC 6763 §6.4).
- `tests/driver.cpp` runs the C ABI and the C11 runtime side by side; the C11 runtime is linked
  against the C11 HTTP, mDNS, policy and JSON oracles. A run has 30,000 generated specs with up
  to two flaws each, 30,000 services, and 1,800 devices. The devices poll and run commands
  against a loopback HTTP server with scripted replies, a clock that jumps back and forward, and
  policies that deny. Results, state values, quota counters and the requests on the wire agree,
  except for the corrections.
- In a run: 3,186 polls and 3,102 commands, 1,877 of them reaching the device. Corrections: 1,083
  specs with paths the HTTP client refuses (the C runtime sent 72 such requests), 5,053 fields
  and 1,466 names without a terminator, 236 state values not cut, and 489 matches through TXT
  keys by case. 561 calls were denied by the policy and 451 rate limited.
- 50 of 52 mutants are caught; one of them, the body buffer's capacity check, only by the
  compile-time checks (no template fills 160 bytes). The other two are equivalent: dropping the
  check for a clock that went back (the unsigned interval then exceeds a minute anyway) and
  sending a content type with an empty body (the HTTP client writes no body headers then).

## LAN driver evidence

- `haus/net/lan.hpp` holds the frames and parsers of Govee, TP-Link Kasa, Sonoff, WiZ, Yeelight,
  LIFX, Broadlink, HomeWizard, BleBox, ECHONET Lite and Xiaomi miIO, constexpr and checked at
  compile time. `src/lan` runs them through the platform: the UDP calls through the new UDP part
  of the §6.1 network interface (`haus_platform_udp_*`), Kasa and Yeelight through the TCP
  helpers, the rest through the HTTP client. Images keep only the drivers their region calls,
  because the linker drops the rest. `main-esp32` grows by 1,280 B (709,200 to 710,480 B; S3
  +1,296 B, P4 +1,600 B), within budget: the unit carries its own number reader, bounded writer
  and key search where the C called `strtol`, `snprintf` and `strstr`.
- Fixes:
  - A Govee status value that did not fit its field was wrapped into it, so a brightness of 300
    read as 44 and an onOff of 2 as on. Through strtol, the value also differed between 32-bit
    targets and 64-bit hosts. Such a reply now fails.
  - A HomeWizard reading that was not a number (`null`, a string) was reported as 0 W, and one
    outside 32 bits was wrapped. Both now fail.
  - A Sonoff device id went into the JSON body as it was, so a quote or a backslash could change
    the command. An id with a quote, a backslash or a control character is refused before
    anything is sent.
  - The ECHONET builder, asked for property data from a null pointer, framed whatever the
    buffer held. It now returns 0.
  - Null buffers in the LIFX, Broadlink and miIO builders and in the Kasa XOR helpers are
    refused (C dereferenced them). A failed Govee parse or query leaves the record zeroed (C left
    the fields it had filled).
- Unchanged: a UDP reply is taken from any sender, ECHONET replies are not matched by transaction
  id, the UDP drivers take IPv4 only, and a timeout of 0 waits without a limit, as the TCP clients
  do.
- `tests/lan.cpp` runs the C ABI and the C11 drivers side by side; the C11 drivers are linked
  against the C11 HTTP and policy oracles. Generated frames and Govee scan replies are compared
  directly. Status and power replies run the native parsers against models of the C11 reading.
  The calls run against a loopback UDP peer and Kasa, line and HTTP servers with scripted
  replies: no reply, empty, cut, oversized, with a NUL, or two datagrams. Targets vary too: denied
  by the policy, port 0, or IPv6. Replies carry near-miss keys (no closing quote, a space before
  the colon, a longer name, a string field that is not a string) and answers placed on the C
  receive buffers' last byte. A held Kasa connection checks that a client stops at the frame's
  end. Results, outputs and the bytes each peer received agree, except for the fixes.
- In a run: 48,000 frames and 18,000 scan replies, 30,000 status and 30,000 power replies against
  the models, 2,400 UDP calls (1,834 sent, 1,039 answered), 456 TCP and 744 HTTP calls.
  Corrections: 17 statuses with a value that does not fit, 28 readings that are not a number and
  22 that do not fit 32 bits, 53 Sonoff ids that would change the body, 640 ECHONET frames with
  a null property pointer.
- 88 of 92 mutants are caught. The first run caught 76; the survivors showed the replies lacked
  near-miss keys, exact buffer edges, other ECHONET services, `ok` without its quotes, a failed
  Sonoff status with a good body and a connection the device keeps open. The model of Sonoff
  ids also reused the header's rule, so it now has its own. The other four are equivalent: a key
  at the very end leaves an empty value either way, a negative number already exceeds the field
  through the unsigned cast, the 504-byte Kasa buffer refuses a 501-byte command by itself, and
  every reader refuses an empty datagram.

## Tuya LAN evidence

- `haus/net/tuya.hpp` frames and opens Tuya LAN 3.3 and 3.4 frames, generic over the cipher, so
  the layout, CRC-32, HMAC-SHA256, padding and request bodies are checked at compile time with a
  stand-in cipher. `src/tuya` passes the platform's AES (`haus/platform/crypto.h`, see
  [core.md](core.md)) and runs the calls over the policy-checked TCP helpers. One 1,024-byte
  buffer holds the request and then the answer; the payload is laid out in the frame and
  encrypted in place, and the decryption scratch is zeroized. `main-esp32` grows by 576 B
  (710,480 to 711,056 B; S3 +592 B, P4 +416 B); the Tuya code in it is 1,996 B.
- Fixes:
  - A version other than 3.3 or 3.4 was framed as 3.3 without its clear header. It is refused
    before anything is sent, and a frame is not opened under it.
  - A device frame with more than 816 bytes of ciphertext was refused by the size of the C
    decryption buffer, though it fits the 1,024-byte frame. It opens now, up to 992 bytes.
  - A query answer longer than the caller's buffer was cut and reported as success. It fails
    now.
  - The device id went into the 3.3 control body and the query body as it was, so a quote or a
    backslash could change the request. An id with a quote, a backslash or a control character
    is refused before anything is sent, by the rule the Sonoff driver uses (`wire::plain`).
  - A frame that failed after its check no longer leaves its return code in the caller's
    variable.
- Unchanged: 3.4 frames use the local key directly (devices that require the 3.4 session key
  negotiation are not served), every request has sequence number 1, the first answer frame is
  taken, a payload is at most 768 bytes and a frame 1,024 bytes. nano-main still sends with an
  all-zero key, since nothing provisions a device's local key yet.
- `tests/tuya.cpp` runs the C ABI and the C11 client side by side; the C11 client is linked
  against the C11 HTTP, policy and SHA-256 oracles. The test builds and checks frames with
  OpenSSL itself. Client frames are compared byte for byte and opened by the test. Device frames
  carry version headers inside and outside the ciphertext, damaged padding, ciphertext that is
  not whole blocks or empty, a changed byte, marker or length, a cut or extended frame, the
  wrong key or version, and buffers around the payload's size. Some damage keeps a valid check:
  a wrong prefix, a frame longer than it says. Others are frames too short for a return code,
  clear headers the version does not skip, and a 17-byte pad. The test models what each must
  open to, and both sides are held to that model. Send and query run against a loopback device
  with scripted answers: missing, cut, extended, with a return code, damaged, too long for the
  buffer, arriving in pieces, or held open so a client must stop at the frame's end. Control
  bodies land around their 511-byte cap.
- In a run: 4,000 CRCs, 8,000 encodes (4,747 framed and opened by the test), 12,000 device
  frames against the model (4,663 opened), 298 sends and 302 queries (385 over TCP, 80 targets
  the policy denied). Corrections: 1,081 calls or frames with an unknown version, 315 with
  ciphertext past 816 bytes, 15 answers that did not fit, 63 ids that would change the body.
- 79 of 84 mutants are caught, over the codec, the C ABI, `wire::plain` and both AES adapters.
  The first run caught 72. The survivors showed the test lacked answers in pieces, damage under
  a recomputed check, clear headers of the other version, a 17-byte pad and a control body at
  its cap. The other five are equivalent or cannot be observed:
  - Twice, a dropped whole-block check is made again by AES itself (the frame codec, and the
    OpenSSL adapter, whose library refuses partial blocks).
  - No valid frame is 1,021 to 1,024 bytes long, so a 1,023-byte cap changes nothing.
  - A frame too short for its return code is refused by the ciphertext checks anyway.
  - The zeroized scratch cannot be seen from the test.

## HomeKit pairing evidence

- One implementation replaces three: the host backend over OpenSSL (`hap_crypto.c`), the ESP
  backend over mbedTLS (`hap_crypto_esp.c`) and the first-party curves it used (`ed25519.h`).
  `haus/crypto/pairing.h` keeps their C ABI; `src/pairing` runs it over the platform's
  cryptography (`haus/platform/crypto.h`, see [core.md](core.md)) and entropy. The core keeps
  SRP-6a (`haus/crypto/srp.hpp`) and the Ed25519 encoding checks (`haus/crypto/ed25519.hpp`);
  hashing, key derivation, the AEAD, the curves and the modular arithmetic come from OpenSSL,
  mbedTLS and libsodium. `firmware/nano/components/net/hap_crypto.h` now includes the native
  header, so `hap.c` builds unchanged.
- Fixes, each counted against the old code by the test:
  - HKDF-SHA512 refused outputs over 128 bytes on hosts while the ESP backend served them. Both
    serve RFC 5869's 255 blocks now, and an empty key, which OpenSSL refuses, is refused on
    every platform.
  - Ed25519 took small-order public keys: the identity, and on ESP also its non-canonical
    encoding, verified a forged signature (R = identity, S = 0) on any message. They are
    refused, as are keys with y ≥ p, an S of L or more and an R of small order (audit C5).
  - SRP reduced a public value of N or more and carried on. The client refuses such a B and the
    accessory such an A; 0 and N were already refused by both.
  - The accessory wrote K and M2 before it checked the client's proof, so a refused proof left
    them in its state. They are written only after the proof matches, and cleared otherwise.
- Unchanged: the C ABI and its struct layouts, the 3072-bit group, the 52-byte limit on a setup
  code, and the output of every exchange both versions accept.
- `tests/pairing.cpp` runs the C ABI against the retired host backend in both SRP roles and
  against the retired ESP curve code (`tests/reference/net`, under other names). SRP also meets
  known answers from fast-srp-hap 2.0.4, HAP-NodeJS's implementation, for three codes and fixed
  secrets. Exchanges mix wrong codes and forged proofs; public values sit at 0, N and above N,
  and an A ≡ 0 (mod N) comes with the proof an attacker would compute for S = 0. Hashes, HKDF
  and the AEAD agree on random inputs, tampered tags are refused, and X25519 and Ed25519 agree
  with both old backends, forgeries included. `tests/crypto.cpp` holds the adapters to the
  published vectors and to each other.
- In a run: 3 SRP known answers (fast-srp-hap); 24 exchanges with the old backend in both roles
  (7 wrong codes, 9 forged proofs refused); 600 SHA-512, 600 HKDF, 600 AEAD (600 tampered) cases;
  400 X25519 and 400 Ed25519 cases agreeing with both old backends (400 forgeries refused); 20 key
  pairs. Corrections: 600 long HKDF outputs, 73 empty HKDF keys, 40 small-order keys, 6
  out-of-range SRP values, 9 keys left after a refused proof.

## HomeKit HAP-IP controller evidence

- `haus/net/hap.h` and `haus/net/hap/*.hpp` replace `firmware/nano/components/net/hap.c` (retained
  as `tests/reference/net/hap.c`) with one C++23 controller over `ByteStream` and caller buffers:
  `_hap._tcp` TXT advertisement parsing with early camera refusal, TLV8 identity/peer persistence
  records, Pair Setup (M1–M6, Method 0/1, short-B padding, expected-id check), Pair Verify
  (M1–M4), ChaCha20-Poly1305 encrypted sessions, streaming `/accessories` parser (omitting camera
  services), typed characteristic reads/writes/subscriptions, interleaved `EVENT/1.0`
  notifications, idle-preserving `haus_hap_poll_event` via `haus_platform_wait_readable`, and
  admin pairing add/remove/list.
- `hap/message.hpp::parseHead` uses bounded `detail::slice` instead of `std::string_view::substr`,
  so `src/hap/hap.cpp` links into pure C11 consumers with zero `libstdc++`/`__cxa_*` symbols.
- `tests/hap.cpp` runs the native C ABI and retired C11 client against a concurrent loopback
  accessory on real sockets: 6 shared outcomes agree; 7 core-only checks pass (60-accessory
  streaming database, notifications, admin pairing management, records, advertisements, policy);
  10 corrections verified (short B, Method 1 hardware auth, mismatched id, NUL in id, event before
  answer, chunked transfer, multi-frame responses, 207 per-item status, JSON value injection, and
  oversize >1024 B frame session termination). `hap_matter_e2e` passes over `libhaus.a`.
