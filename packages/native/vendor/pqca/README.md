# PQCA mlkem-native and mldsa-native (vendored portable C90 core)

This directory contains the unmodified portable C90 reference implementations of:

- **mlkem-native** `v2.1.0` (`4d69d6b0358e678e3a694ea1bb8404a1770f68e`, https://github.com/pq-code-package/mlkem-native) — FIPS 203 ML-KEM-768
- **mldsa-native** `v2.1.0` (`c9999d77599a9f0f0281ad745ad59a83f177b22c`, https://github.com/pq-code-package/mldsa-native) — FIPS 204 ML-DSA-65

Both projects are maintained under the Linux Foundation Post-Quantum Cryptography Alliance (PQCA)
and dual-licensed under `Apache-2.0 OR ISC OR MIT` (see `LICENSE-APACHE`, `LICENSE-ISC`, `LICENSE-MIT`).

Haus configuration headers (`haus_pq_alloc.h`, `haus_mlkem_config.h`, `haus_mldsa_config.h`) configure:
- Fixed parameter sets: ML-KEM-768 (`MLK_CONFIG_PARAMETER_SET=768`) and ML-DSA-65 (`MLD_CONFIG_PARAMETER_SET=65`)
- Portable constant-time C90 (`MLK_CONFIG_NO_ASM`, `MLD_CONFIG_NO_ASM`)
- Low-RAM lazy matrix expansion (`MLD_CONFIG_REDUCE_RAM`)
- Serial FIPS-202 (`MLK_CONFIG_SERIAL_FIPS202_ONLY`, `MLD_CONFIG_SERIAL_FIPS202_ONLY`)
- Bounded zeroizing heap allocation for large intermediates (`MLK_CONFIG_CUSTOM_ALLOC_FREE`, `MLD_CONFIG_CUSTOM_ALLOC_FREE`)
- Platform entropy (`haus_platform_entropy`) and zeroization (`haus_zeroize`)
