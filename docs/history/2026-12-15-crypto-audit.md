# Phase 78 §7.2 audit of first-party cryptography

Audit of the cryptography Haus implements itself, as Phase 78 §7.2 asks: SHA-256, Ed25519,
X25519, the HAP crypto and canonical signing. Dated 2026-12-15 against `main` after `ed63c8a6`.

## Method and limits

- The sources were read for each item §7.2 lists: key handling, side channels, secure
  comparison, nonce uniqueness, entropy, zeroization, authentication before state mutation,
  replay protection and buffer validation.
- Firmware code was compiled with the image toolchains (GCC 14.2 for ESP32, ESP32-S3 and the
  RISC-V targets, `-Os`), and the generated code was read for branches on secret data and for
  library calls. Branches were counted with `objdump`, not judged from the C source.
- Library behaviour comes from the sources the wrappers call: OpenSSL 3.6.0 `crypto/bn/bn_exp.c`
  and the mbedTLS 3.6.5 port in ESP-IDF v5.5.4.
- No timing was measured: that needs the boards (HIL). So nothing here is called constant-time;
  the evidence is what the compiled code does, and absence of a branch in one build proves
  nothing for another compiler or option.

## Inventory

| Primitive                          | Where                                                                | Implementation                          | Used by                                   |
| ---------------------------------- | -------------------------------------------------------------------- | --------------------------------------- | ----------------------------------------- |
| SHA-256, HMAC-SHA256, HKDF-SHA256  | `packages/native` `haus/crypto/sha256.hpp`                           | First-party C++23                       | Snapshots, HBus v2, Tuya v3.4 frames      |
| Comparison, zeroization            | `packages/native` `haus/crypto/secure.hpp`                           | First-party                             | All of the above, HAP                     |
| X25519, Ed25519 (devices)          | `firmware/nano/components/net/ed25519.h`                             | First-party, 16-bit limbs in `int64_t`  | ESP HAP backend (`hap_crypto_esp.c`) only |
| X25519, Ed25519 (host)             | `firmware/nano/components/net/hap_crypto.c`                          | OpenSSL EVP                             | The CI HAP/Matter fixture                 |
| SHA-512, HKDF, ChaCha20-Poly1305   | `hap_crypto.c`, `hap_crypto_esp.c`                                   | OpenSSL; mbedTLS                        | HAP controller                            |
| SRP-6a (3072-bit)                  | `hap_crypto.c`, `hap_crypto_esp.c`                                   | OpenSSL BN; mbedTLS MPI, hardware MPI   | HAP Pair Setup                            |
| Release canonical JSON, signatures | `packages/core/src/protocol/releases.ts`, `scripts/updates/trust.ts` | First-party JSON, `node:crypto` Ed25519 | Update metadata                           |
| Command canonical JSON             | `apps/hub/src/control/canonical.ts`, `fingerprint.ts`                | First-party JSON, `node:crypto` HMAC    | Command fingerprints                      |
| Cluster envelope                   | `apps/hub/src/cluster/crypto`                                        | `node:crypto` throughout                | Hub-to-Hub secrets                        |

## Findings

| ID  | Severity | Finding                                                                            | Status       |
| --- | -------- | ---------------------------------------------------------------------------------- | ------------ |
| C1  | High     | `ed25519.h` branches on secret data on ESP32 and ESP32-S3                          | Open         |
| C2  | High     | `ed25519.h` scalar reduction branches on the signing nonce and `s` on every target | Open         |
| C3  | Medium   | `ed25519.h` leaves secret intermediates on the stack                               | Open         |
| C4  | Medium   | Host SRP exponentiates secrets on OpenSSL's variable-time path                     | Open         |
| C5  | Low      | `ed25519.h` accepts a public key whose y is not reduced                            | Open         |
| C6  | Low      | `ed25519.h` copies the secret nonce prefix to the heap for long messages           | Open         |
| C7  | Unknown  | ESP SRP timing on the hardware MPI is undocumented                                 | Not verified |

**C1.** Xtensa has no carry flag, and on ESP32 (LX6) and ESP32-S3 (LX7) GCC propagates the carry
of every 64-bit addition with a short forward branch (`bgeu a, b, +5` around one increment). The
field arithmetic keeps 16-bit limbs in `int64_t`, so these branches run on secret values: at
`-Os` on ESP32-S3, `haus_fe_carry` has 7 conditional branches, `haus_fe_mul` 4, `haus_fe_pack` 6
and `haus_sc_reduce_mod_l` 16. All of them run inside the X25519 ladder and Ed25519 signing.
Whether a taken branch costs measurably more on these cores was not measured. The header comment
"Constant-time" is not supported on these targets. On RISC-V at `-Os` the field routines compile
without data branches: GCC recognised `haus_sar16`'s ternary as an arithmetic shift, and the
remaining branches test the loop counter only. That is a property of one compiler and option.

**C2.** `haus_sc_reduce_mod_l` corrects a floor division with
`if ((x[j] + 128) < 0 && (x[j] + 128) % 256 != 0) carry -= 1;`. It runs on the hash that becomes
the nonce `r` and on `s = r + h·a`; on RISC-V it compiles to `blt`, `bne`, `bgeu` and `beqz` on
those values. The constant divisor itself compiles to shifts: neither target calls `__divdi3`
or `__moddi3`.

**C3.** `haus_ed25519_sign_pure` zeroizes `az`, `r_hash` and `r_sc`, but not the 64-entry `x`
array that holds `r + h·a` before reduction, from which `a` follows. The X25519 ladder zeroizes
the clamped scalar but leaves its field temporaries (`a` to `f`), and `haus_fe_mul` its
31-entry product.

**C4.** `hap_crypto.c` raises `g = 5` to the secret exponents `a`, `b` and the password-derived
`x` with `BN_mod_exp`, without `BN_FLG_CONSTTIME`. OpenSSL 3.6.0 then takes
`BN_mod_exp_mont_word`, because the base is one word, and that path is not constant-time in the
exponent; only the flag selects `BN_mod_exp_mont_consttime`. The file serves the CI fixture
today. It becomes production code when hosts (Air, Pro, Max, DIY Hub) run the HAP controller
from the native core, which §5.2 plans.

**C5.** `haus_ge_unpack_neg` masks the sign bit and does not check that y is below p, so an
encoding with `y ≥ p` is taken as the point of `y − p`. RFC 8032 §5.1.3 says decoding fails
there. That is malleability of the key encoding, not a forgery: the signature check still
holds.

**C6.** `haus_ed25519_sha512_cat` falls back to `malloc` above 640 bytes, so signing a long
message copies the secret prefix `az[32..63]` to the heap. It is zeroized before `free`, and the
HAP messages signed today stay below the limit: two 32-byte keys and an identifier of at most
48 bytes.

**C7.** With `CONFIG_MBEDTLS_HARDWARE_MPI=y` and no `CONFIG_MBEDTLS_LARGE_KEY_SOFTWARE_MPI`, the
3072-bit SRP exponentiations run on the hardware accelerator. Espressif does not document its
timing with respect to the exponent.

## Verified as sound

- **Comparison.** `haus_ct_eq` ORs the differences of every byte. Compiled for ESP32 and RISC-V
  at `-Os`, the loop has no branch but its counter, and the result is computed without one
  (`nsau`, `seqz`); the only branches test the public length and null pointers.
- **Zeroization.** `crypto::zeroize` writes through a `volatile` pointer at run time; HMAC and
  HKDF clear their keys, pads and intermediate blocks, and HMAC's final step clears the context.
- **SHA-256 family.** The FIPS 180-2 examples, RFC 4231 and RFC 5869 vectors are proven at
  compile time in `src/sha256`, and the unit is differential against the retired C11 code.
- **HAP sessions.** A failed AEAD decryption zeroizes its output in both backends. SRP refuses
  `B mod N = 0`, `A mod N = 0` and `u = 0`, and compares M1 and M2 with `haus_ct_eq`. Pair Verify
  checks the accessory's signature with the stored long-term key before deriving session keys;
  each direction has its own HKDF key and a 64-bit counter from 0, and ephemeral keys are
  zeroized.
- **Entropy.** HAP keys and nonces come from `esp_fill_random` while Wi-Fi runs, when ESP-IDF
  documents the RNG as true random; the ESP32-P4, which has no radio, keeps its SAR ADC entropy
  source on from application start. The other `esp_random` call matches health replies to
  requests and protects nothing.
- **Release signatures.** `parseCanonical` accepts only the byte-exact canonical form, which
  refuses duplicate keys, other spellings, unsafe integers and lone surrogates. Signatures are
  exactly 64 bytes of base64url with canonical trailing bits, verified with `node:crypto`
  Ed25519 over a role-tagged input after the key type and identifier are checked.
- **Command fingerprints.** HMAC-SHA256 with an HKDF-derived key (the derived bytes are wiped
  after import) over canonical JSON with sorted keys, finite numbers, plain objects only, and
  cycle, depth and size limits. They identify commands and sign nothing.
- **Cluster envelopes.** `node:crypto` X25519, HKDF and AES-256-GCM with a fresh 32-byte salt,
  12-byte IV and 16-byte nonce per envelope. Home, recipient, timestamps, clock skew, epoch and
  watermark are checked first; the Ed25519 signature is verified before the replay guard
  records the nonce, so a forged envelope cannot use up a nonce.

## Remediation

- C1 to C3, C5, C6: move X25519 and Ed25519 into the native core with the HAP slice. Use mbedTLS
  Curve25519 (enabled in the images' `sdkconfig`) for X25519 only after its generated code passes
  the same branch check on Xtensa; for Ed25519, which mbedTLS 3.6 lacks, either a vetted library
  (libsodium as an ESP-IDF managed component, which adds a dependency) or limb arithmetic whose
  carries are computed without branches, checked in CI by disassembling the shipped objects. Add
  RFC 8032 vectors, a differential against OpenSSL, canonical key checks and zeroization of every
  secret temporary. Remove the "constant-time" claim until the generated code supports it.
- C4: set `BN_FLG_CONSTTIME` on `a`, `b` and `x` (or use `BN_mod_exp_mont_consttime`) when the
  HAP code moves into the native core, with a test that the flag is set.
- C7: measure on hardware when HIL is available; record the result here.

## Status after the HAP crypto slice

HAP pairing cryptography moved into the native core (`haus/crypto/pairing.h`, `src/pairing`).
`ed25519.h`, `hap_crypto.c` and `hap_crypto_esp.c` left the firmware; the C files are the
differential oracles in `packages/native/tests/reference/net`. X25519 and Ed25519 now come from
libsodium 1.0.22 on ESP-IDF (Espressif's `espressif/libsodium` 1.0.22~1, hash-pinned in
`firmware/nano/targets/main-*.lock`) and from OpenSSL on hosts; SHA-512, HKDF,
ChaCha20-Poly1305 and the SRP arithmetic from mbedTLS and OpenSSL. One SRP-6a
(`haus/crypto/srp.hpp`) runs over either.

| ID  | Status                                | Evidence                                                                                              |
| --- | ------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| C1  | Open on Xtensa; branch-free on RISC-V | Machine code of each main image, checked by `firmware/nano/tools/timing.ts`                           |
| C2  | Closed                                | libsodium's `sc25519_reduce` and `sc25519_muladd`: no conditional branch on RISC-V; Xtensa only as C1 |
| C3  | Partly closed                         | Seeds, clamped keys and nonces are zeroized; ladder temporaries are not (below)                       |
| C4  | Closed                                | `BN_mod_exp_mont_consttime` with `BN_FLG_CONSTTIME`; the test checks the symbols                      |
| C5  | Closed                                | `haus/crypto/ed25519.hpp` refuses y ≥ p, S ≥ L and small-order keys and R first                       |
| C6  | Closed                                | libsodium streams the message into SHA-512; no copy, no heap                                          |
| C7  | Not verified                          | Unchanged: SRP still exponentiates on the chips' MPI accelerators                                     |

**C1, re-audited on libsodium.** Choosing a vetted library did not settle C1, so the shipped
images were disassembled again (GCC 14.2, `-Os`), function by function:

- On ESP32 and ESP32-S3 libsodium's `fe25519_cswap` and `fe25519_cmov` compile to `movnez` and
  `moveqz` without branches, but every 64-bit addition and subtraction in its field and scalar
  arithmetic becomes the same carry branch the audit found in `ed25519.h`: 1,030 across the 22
  secret-path functions (`fe25519_mul` 114 per copy, `sc25519_muladd` 398). Any portable C with
  64-bit intermediates compiles this way on these cores; no GCC option changes the expansion.
  It stays open until a branch-free formulation exists in a vetted library or the timing is
  measured on the boards and found flat.
- On ESP32-P4 (RISC-V) the carries are `sltu`, without branches. But GCC's interprocedural
  constant propagation learned that `fe25519_cswap`'s swap bit is 0 or 1 and replaced the mask
  with 20 `beqz` branches on it: a branch on each bit of the X25519 secret in every ladder step.
  `firmware/nano/targets/sodium.cmake` compiles the libsodium component with `-fno-ipa-cp`
  (+80 B), after which none of the 22 functions has a conditional branch.
- `timing.ts` runs after every main image build. It fails on any conditional branch in those
  functions except the Xtensa carry and borrow idiom, which it counts, and it fails if one of the
  seven core functions is missing. It reported the P4 swap before the flag. No branch is a
  necessary condition only: instruction timing, caches and the accelerators are not measured.

**C3, for libsodium.** Its signing zeroizes the expanded key and the nonce, and its ladder its
copy of the scalar; the adapter zeroizes the 64-byte secret key it expands. The ladder's field
temporaries, the projective coordinates of R and the hash state are left on the stack.

**Behaviour corrections** (counted by `packages/native/tests/pairing.cpp` against the old code):
HKDF serves outputs up to 255 × 64 bytes (the host code refused more than 128) and refuses an
empty key; Ed25519 refuses small-order and non-canonical keys the old code accepted (the ESP
backend took the identity and a non-canonical encoding of it with R = identity, S = 0; OpenSSL
took the identity); SRP refuses A or B at least N, which the old code reduced and accepted; and
a refused client proof leaves the accessory's K and M2 cleared, where the old code had already
written them.

**Cost.** libsodium adds about 69 KB to every main image (69,318 B on ESP32-P4: 30,720 B is
Ed25519's fixed-base table, about 4.4 KB the field multiplication and squaring it compiles twice,
once per unit). `main-esp32` grows from 711,056 to 778,944 B (50.5 % OTA headroom, budget 49 %),
`main-esp32s3` to 777,664 B, and `main-esp32p4` from 601,744 to 668,784 B, 8,784 B over its
660,000 B budget (`main-c6-esp32p4` is the same image). The budget was not raised (§37.2); what
the P4 map shows:

- Source: libsodium's `ed25519_ref10` (60,376 B) and `x25519_ref10` (7,838 B). The fixed-base
  table serves Ed25519 signing, which the controller needs for Pair Setup and Pair Verify, and
  the library has no smaller variant. The field arithmetic compiled into both units is the only
  duplicate, and removing it means patching the library.
- Flags: `-Oz` instead of `-Os` made no difference to the two curve units; `-fno-ipa-cp` costs
  80 B.
- The other large contributors are fixed by their components: esp_hosted's protobuf
  descriptors (81,030 B) and its always-built raw-throughput, OTA and virtual-serial code. The
  only unused option the image can drop is esp_hosted's Wi-Fi iTWT (804 B).
- Cold metadata: 64,767 B of merged string literals, of which about 13 KB are assertion
  expressions and 6.7 KB file names. Silent assertions would fit the budget but remove the
  failure messages from every P4 image; that trades diagnostics for size, so it is not done
  here.

The image fits the P4's OTA slot with wide margin (the hardware gate of `budget.ts` passes); only
the CI regression budget is exceeded. The owner decides between raising that budget and the
trade-offs above.

**Update, 2026-12-24** ([report](2026-12-24-nano-size.md)). Two of these costs are gone without a
change to the library: a unity build compiles the two curve units as one, with one copy of the
field arithmetic, and `platform/sodium/scalar.cpp` replaces `sc25519_muladd`. The replacement
computes `a * b + c` as an exact 512-bit integer with carries in bit logic and reduces it with
`sc25519_reduce`, so on Xtensa the 398 carry branches of C1 in that function are gone too. It is
authored code on a secret path and has had no independent review.
