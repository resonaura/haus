/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

#include "haus/crypto/pq.h"
#include "haus/crypto/secure.hpp"
#include "haus/platform/entropy.h"
#include "pqca/haus_pq_alloc.h"

#include <atomic>
#include <cstdlib>
#include <cstring>
#include <span>

#define MLK_CONFIG_FILE "haus_mlkem_config.h"
#include "pqca/mlkem/mlkem_native.h"

#define MLD_CONFIG_FILE "haus_mldsa_config.h"
#include "pqca/mldsa/mldsa_native.h"

namespace {

constexpr std::size_t kMaxTotalPqAlloc = 65536U;
constexpr std::size_t kPqAlign = 32U;
std::atomic<std::size_t> g_active{0U};
std::atomic<std::size_t> g_peak{0U};
std::atomic<std::size_t> g_allocs{0U};
std::atomic<std::size_t> g_failures{0U};

bool reserveAlloc(std::size_t bytes) {
    std::size_t cur = g_active.load(std::memory_order_relaxed);
    for (;;) {
        if (bytes > kMaxTotalPqAlloc || cur > kMaxTotalPqAlloc - bytes) return false;
        if (g_active.compare_exchange_weak(cur, cur + bytes, std::memory_order_relaxed)) break;
    }
    const std::size_t next = cur + bytes;
    g_allocs.fetch_add(1U, std::memory_order_relaxed);
    std::size_t peak = g_peak.load(std::memory_order_relaxed);
    while (next > peak && !g_peak.compare_exchange_weak(peak, next, std::memory_order_relaxed)) {}
    return true;
}

} // namespace

extern "C" {

void *haus_pq_alloc(size_t bytes) {
    if (bytes == 0U || !reserveAlloc(bytes)) {
        g_failures.fetch_add(1U, std::memory_order_relaxed);
        return nullptr;
    }
    auto *raw = static_cast<std::uint8_t *>(std::calloc(1U, bytes + kPqAlign));
    if (raw == nullptr) {
        g_active.fetch_sub(bytes, std::memory_order_relaxed);
        g_failures.fetch_add(1U, std::memory_order_relaxed);
        return nullptr;
    }
    const std::uintptr_t base = reinterpret_cast<std::uintptr_t>(raw);
    const std::size_t offset = kPqAlign - (base & (kPqAlign - 1U));
    std::uint8_t *aligned = raw + offset;
    aligned[-1] = static_cast<std::uint8_t>(offset);
    return aligned;
}

void haus_pq_free(void *ptr, size_t bytes) {
    if (ptr == nullptr) return;
    auto *aligned = static_cast<std::uint8_t *>(ptr);
    const std::size_t offset = aligned[-1];
    haus::crypto::zeroize(std::span<std::uint8_t>(aligned, bytes));
    std::free(aligned - offset);
    g_active.fetch_sub(bytes, std::memory_order_relaxed);
}

void haus_pq_zeroize(void *ptr, size_t bytes) {
    if (ptr == nullptr || bytes == 0U) return;
    haus::crypto::zeroize(std::span<std::uint8_t>(static_cast<std::uint8_t *>(ptr), bytes));
}

int haus_pq_randombytes(uint8_t *out, size_t len) {
    if (out == nullptr || len == 0U) return -1;
    return haus_platform_entropy(out, len) ? 0 : -1;
}

void haus_pq_mem_stats_reset(void) {
    g_peak.store(g_active.load(std::memory_order_relaxed), std::memory_order_relaxed);
    g_allocs.store(0U, std::memory_order_relaxed);
    g_failures.store(0U, std::memory_order_relaxed);
}

void haus_pq_mem_stats_get(haus_pq_mem_stats_t *out) {
    if (out == nullptr) return;
    out->active_bytes = g_active.load(std::memory_order_relaxed);
    out->peak_bytes = g_peak.load(std::memory_order_relaxed);
    out->alloc_count = g_allocs.load(std::memory_order_relaxed);
    out->alloc_failures = g_failures.load(std::memory_order_relaxed);
}

bool haus_pq_mlkem768_keypair_derand(uint8_t pk[HAUS_PQ_MLKEM768_PK_BYTES],
                                     uint8_t sk[HAUS_PQ_MLKEM768_SK_BYTES],
                                     const uint8_t coins[HAUS_PQ_MLKEM768_COINS_BYTES]) {
    if (pk == nullptr || sk == nullptr || coins == nullptr) return false;
    return haus_mlk_keypair_derand(pk, sk, coins) == 0;
}

bool haus_pq_mlkem768_encaps(uint8_t ct[HAUS_PQ_MLKEM768_CT_BYTES],
                             uint8_t ss[HAUS_PQ_MLKEM768_SS_BYTES],
                             const uint8_t pk[HAUS_PQ_MLKEM768_PK_BYTES]) {
    if (ct == nullptr || ss == nullptr || pk == nullptr) return false;
    if (haus_mlk_check_pk(pk) != 0) return false;
    return haus_mlk_enc(ct, ss, pk) == 0;
}

bool haus_pq_mlkem768_decaps(uint8_t ss[HAUS_PQ_MLKEM768_SS_BYTES],
                             const uint8_t ct[HAUS_PQ_MLKEM768_CT_BYTES],
                             const uint8_t sk[HAUS_PQ_MLKEM768_SK_BYTES]) {
    if (ss == nullptr || ct == nullptr || sk == nullptr) return false;
    return haus_mlk_dec(ss, ct, sk) == 0;
}

bool haus_pq_mldsa65_keypair_derand(uint8_t pk[HAUS_PQ_MLDSA65_PK_BYTES],
                                    uint8_t sk[HAUS_PQ_MLDSA65_SK_BYTES],
                                    const uint8_t seed[HAUS_PQ_MLDSA65_SEED_BYTES]) {
    if (pk == nullptr || sk == nullptr || seed == nullptr) return false;
    return haus_mld_keypair_internal(pk, sk, seed) == 0;
}

bool haus_pq_mldsa65_sign(uint8_t sig[HAUS_PQ_MLDSA65_SIG_BYTES], const uint8_t *msg, size_t msg_len,
                          const uint8_t sk[HAUS_PQ_MLDSA65_SK_BYTES]) {
    if (sig == nullptr || sk == nullptr || (msg == nullptr && msg_len > 0U)) return false;
    static constexpr uint8_t kEmpty[1] = {0U};
    return haus_mld_signature(sig, msg_len > 0U ? msg : kEmpty, msg_len, kEmpty, 0U, sk) == 0;
}

bool haus_pq_mldsa65_verify(const uint8_t sig[HAUS_PQ_MLDSA65_SIG_BYTES], const uint8_t *msg,
                            size_t msg_len, const uint8_t pk[HAUS_PQ_MLDSA65_PK_BYTES]) {
    if (sig == nullptr || pk == nullptr || (msg == nullptr && msg_len > 0U)) return false;
    static constexpr uint8_t kEmpty[1] = {0U};
    return haus_mld_verify(sig, msg_len > 0U ? msg : kEmpty, msg_len, kEmpty, 0U, pk) == 0;
}

} // extern "C"
