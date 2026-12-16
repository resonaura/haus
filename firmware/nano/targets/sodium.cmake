# SPDX-License-Identifier: GPL-3.0-or-later
# libsodium (the curves of HomeKit pairing): keep GCC from specializing its constant-time
# helpers. Interprocedural constant propagation learns that fe25519_cswap's swap bit is 0 or 1
# and turns the mask into branches on RISC-V. tools/timing.ts checks each image's machine code.
if(TARGET __idf_espressif__libsodium)
  target_compile_options(__idf_espressif__libsodium PRIVATE -fno-ipa-cp)
endif()
