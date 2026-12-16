/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * File-backed NOR flash and persistent ECDSA P-256 TLS identity helpers for nano-tls-server.
 */

#pragma once

#include "haus/platform/entropy.h"
#include "haus/storage/domain.h"

#include <cstdint>
#include <cstring>
#include <fcntl.h>
#include <openssl/bio.h>
#include <openssl/evp.h>
#include <openssl/pem.h>
#include <openssl/x509.h>
#include <openssl/x509v3.h>
#include <string>
#include <sys/stat.h>
#include <unistd.h>
#include <vector>

namespace haus::tls_runner {

struct FileNorFlash {
    int fd = -1;
    std::uint32_t sectorSize = 4096U;
    std::uint32_t sectorCount = 32U;
    std::vector<std::uint8_t> mem;

    bool openPath(const std::string &path, std::uint32_t sectors) {
        sectorCount = sectors;
        const std::size_t total = static_cast<std::size_t>(sectors) * sectorSize;
        mem.assign(total, 0xffU);
        fd = ::open(path.c_str(), O_RDWR | O_CREAT, 0600);
        if (fd < 0) return false;
        struct stat st{};
        if (::fstat(fd, &st) == 0 && static_cast<std::size_t>(st.st_size) == total) {
            (void)::pread(fd, mem.data(), total, 0);
        } else {
            (void)::ftruncate(fd, static_cast<off_t>(total));
            (void)::pwrite(fd, mem.data(), total, 0);
            (void)::fsync(fd);
        }
        return true;
    }

    void closeFile() {
        if (fd >= 0) {
            (void)::fsync(fd);
            ::close(fd);
            fd = -1;
        }
    }

    haus_block_flash_ops_t ops() {
        return {this, sectorSize, sectorCount,
                [](void *c, uint32_t off, uint8_t *dst, size_t len) -> bool {
                    auto &f = *static_cast<FileNorFlash *>(c);
                    if (off + len > f.mem.size()) return false;
                    std::memcpy(dst, f.mem.data() + off, len);
                    return true;
                },
                [](void *c, uint32_t off, const uint8_t *src, size_t len) -> bool {
                    auto &f = *static_cast<FileNorFlash *>(c);
                    if (off + len > f.mem.size()) return false;
                    for (size_t i = 0U; i < len; ++i) f.mem[off + i] &= src[i];
                    return ::pwrite(f.fd, f.mem.data() + off, len, static_cast<off_t>(off)) ==
                               static_cast<ssize_t>(len) &&
                           ::fsync(f.fd) == 0;
                },
                [](void *c, uint32_t sec) -> bool {
                    auto &f = *static_cast<FileNorFlash *>(c);
                    if (sec >= f.sectorCount) return false;
                    const std::size_t off = static_cast<std::size_t>(sec) * f.sectorSize;
                    std::memset(f.mem.data() + off, 0xff, f.sectorSize);
                    return ::pwrite(f.fd, f.mem.data() + off, f.sectorSize, static_cast<off_t>(off)) ==
                               static_cast<ssize_t>(f.sectorSize) &&
                           ::fsync(f.fd) == 0;
                }};
    }
};

struct TlsIdentity {
    X509 *cert = nullptr;
    EVP_PKEY *pkey = nullptr;
    std::string certPem;
    std::string fingerprintHex;

    ~TlsIdentity() {
        if (cert) X509_free(cert);
        if (pkey) EVP_PKEY_free(pkey);
    }
};

inline bool loadOrCreateStorageKey(const std::string &path, std::uint8_t key[32]) {
    const int fd = ::open(path.c_str(), O_RDWR | O_CREAT, 0600);
    if (fd < 0) return false;
    struct stat st{};
    bool ok = false;
    if (::fstat(fd, &st) == 0 && st.st_size == 32) {
        ok = ::pread(fd, key, 32, 0) == 32;
    } else if (haus_platform_entropy(key, 32U)) {
        ok = ::pwrite(fd, key, 32, 0) == 32 && ::fsync(fd) == 0;
    }
    ::close(fd);
    return ok;
}

inline bool finalizeTlsIdentity(TlsIdentity &out) {
    unsigned char md[32]{};
    unsigned int mdLen = 0U;
    if (X509_digest(out.cert, EVP_sha256(), md, &mdLen) != 1 || mdLen != 32U) return false;
    static constexpr char kHex[] = "0123456789abcdef";
    out.fingerprintHex.resize(64U);
    for (std::size_t i = 0U; i < 32U; ++i) {
        out.fingerprintHex[i * 2U] = kHex[md[i] >> 4U];
        out.fingerprintHex[i * 2U + 1U] = kHex[md[i] & 0x0fU];
    }
    BIO *bio = BIO_new(BIO_s_mem());
    if (!bio) return false;
    const bool wrote = PEM_write_bio_X509(bio, out.cert) == 1;
    char *pemPtr = nullptr;
    const long pemLen = BIO_get_mem_data(bio, &pemPtr);
    if (wrote && pemPtr != nullptr && pemLen > 0) out.certPem.assign(pemPtr, static_cast<std::size_t>(pemLen));
    BIO_free(bio);
    return wrote && !out.certPem.empty();
}

inline bool loadOrCreateTlsIdentity(haus_domain_store_t &store, const char *hubId, TlsIdentity &out) {
    std::uint8_t certDer[HAUS_DOMAIN_MAX_VAL]{};
    std::uint8_t keyDer[HAUS_DOMAIN_MAX_VAL]{};
    std::size_t certLen = 0U, keyLen = 0U;
    if (haus_domain_get(&store, HAUS_REC_CREDENTIAL, "tls:cert", certDer, sizeof certDer, &certLen, nullptr) ==
            HAUS_STORE_OK &&
        haus_domain_get(&store, HAUS_REC_CREDENTIAL, "tls:key", keyDer, sizeof keyDer, &keyLen, nullptr) ==
            HAUS_STORE_OK &&
        certLen > 0U && keyLen > 0U) {
        const unsigned char *cp = certDer;
        const unsigned char *kp = keyDer;
        out.cert = d2i_X509(nullptr, &cp, static_cast<long>(certLen));
        out.pkey = d2i_AutoPrivateKey(nullptr, &kp, static_cast<long>(keyLen));
        if (out.cert != nullptr && out.pkey != nullptr && finalizeTlsIdentity(out)) return true;
        if (out.cert) X509_free(out.cert);
        if (out.pkey) EVP_PKEY_free(out.pkey);
        out.cert = nullptr;
        out.pkey = nullptr;
    }

    out.pkey = EVP_EC_gen("P-256");
    out.cert = X509_new();
    if (!out.pkey || !out.cert) return false;
    X509_set_version(out.cert, 2L);
    std::uint8_t ser[8]{};
    (void)haus_platform_entropy(ser, sizeof ser);
    ASN1_INTEGER_set_uint64(X509_get_serialNumber(out.cert),
                            (static_cast<std::uint64_t>(ser[0] & 0x7fU) << 56U) | 1ULL);
    X509_gmtime_adj(X509_getm_notBefore(out.cert), -3600L);
    X509_gmtime_adj(X509_getm_notAfter(out.cert), 10L * 365L * 86400L);
    X509_set_pubkey(out.cert, out.pkey);

    X509_NAME *name = X509_NAME_new();
    if (!name) return false;
    X509_NAME_add_entry_by_txt(name, "O", MBSTRING_ASC, reinterpret_cast<const unsigned char *>("Haus"), -1, -1, 0);
    X509_NAME_add_entry_by_txt(name, "CN", MBSTRING_ASC, reinterpret_cast<const unsigned char *>(hubId), -1, -1, 0);
    X509_set_subject_name(out.cert, name);
    X509_set_issuer_name(out.cert, name);
    X509_NAME_free(name);

    X509V3_CTX v3{};
    X509V3_set_ctx_nodb(&v3);
    X509V3_set_ctx(&v3, out.cert, out.cert, nullptr, nullptr, 0);
    if (X509_EXTENSION *san = X509V3_EXT_conf_nid(nullptr, &v3, NID_subject_alt_name, "IP:127.0.0.1,DNS:localhost")) {
        X509_add_ext(out.cert, san, -1);
        X509_EXTENSION_free(san);
    }
    if (X509_sign(out.cert, out.pkey, EVP_sha256()) <= 0) return false;

    unsigned char *cOut = nullptr;
    const int cLen = i2d_X509(out.cert, &cOut);
    unsigned char *kOut = nullptr;
    const int kLen = i2d_PrivateKey(out.pkey, &kOut);
    const bool stored =
        cLen > 0 && kLen > 0 && static_cast<std::size_t>(cLen) <= HAUS_DOMAIN_MAX_VAL &&
        static_cast<std::size_t>(kLen) <= HAUS_DOMAIN_MAX_VAL &&
        haus_domain_put(&store, HAUS_REC_CREDENTIAL, "tls:cert", cOut, static_cast<std::size_t>(cLen), true, nullptr) ==
            HAUS_STORE_OK &&
        haus_domain_put(&store, HAUS_REC_CREDENTIAL, "tls:key", kOut, static_cast<std::size_t>(kLen), true, nullptr) ==
            HAUS_STORE_OK;
    OPENSSL_free(cOut);
    OPENSSL_free(kOut);
    return stored && finalizeTlsIdentity(out);
}

} // namespace haus::tls_runner
