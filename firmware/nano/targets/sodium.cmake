# SPDX-License-Identifier: GPL-3.0-or-later
# libsodium (the curves of HomeKit pairing): keep GCC from specializing its constant-time
# helpers. Interprocedural constant propagation learns that fe25519_cswap's swap bit is 0 or 1
# and turns the mask into branches on RISC-V. tools/timing.ts checks each image's machine code.
if(TARGET __idf_espressif__libsodium)
  target_compile_options(__idf_espressif__libsodium PRIVATE -fno-ipa-cp)
  # packages/native/platform/sodium/scalar.cpp does this function's work in a twentieth of its
  # size; only the main image, which signs, has the curves.
  target_link_libraries(__idf_espressif__libsodium INTERFACE
    "-Wl,--wrap=sc25519_muladd" "-u __wrap_sc25519_muladd")
  # Both curves include the same static field arithmetic; one unit holds one copy of it.
  get_target_property(haus_sodium __idf_espressif__libsodium SOURCE_DIR)
  set_source_files_properties(
    ${haus_sodium}/libsodium/src/libsodium/crypto_core/ed25519/ref10/ed25519_ref10.c
    ${haus_sodium}/libsodium/src/libsodium/crypto_scalarmult/curve25519/ref10/x25519_ref10.c
    TARGET_DIRECTORY __idf_espressif__libsodium
    PROPERTIES UNITY_GROUP curves)
  set_target_properties(__idf_espressif__libsodium PROPERTIES
    UNITY_BUILD ON UNITY_BUILD_MODE GROUP)
endif()
