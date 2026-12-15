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
