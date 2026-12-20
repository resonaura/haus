/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
#pragma once

/*
 * Production Matter attestation trust store & operational credentials issuer (Phase 78 A15).
 * Replaces ESP-Matter test PAA trust stores, ExampleOperationalCredentialsIssuer, and the
 * hardcoded test IPK with fail-closed provisioned PAA lookup (from encrypted factory/runtime NVS)
 * and a per-device persisted P-256 Root CA + per-fabric random IPK.
 */

#include <sdkconfig.h>

#if defined(HAUS_ENABLE_MATTER) && \
    (defined(CONFIG_CUSTOM_ATTESTATION_TRUST_STORE) || defined(CONFIG_CUSTOM_OPERATIONAL_CREDS_ISSUER))

#include "haus/crypto/secure.hpp"
#include <algorithm>
#include <cstdio>
#include <cstring>

#include <controller/OperationalCredentialsDelegate.h>
#include <credentials/CHIPCert.h>
#include <credentials/GroupDataProvider.h>
#include <credentials/attestation_verifier/DeviceAttestationVerifier.h>
#include <crypto/CHIPCryptoPAL.h>
#include <esp_matter_attestation_trust_store.h>
#include <esp_matter_controller_credentials_issuer.h>
#include <lib/asn1/ASN1.h>
#include <lib/core/TLV.h>
#include <lib/support/CHIPMem.h>
#include <lib/support/CodeUtils.h>
#include <lib/core/CHIPPersistentStorageDelegate.h>
#include <lib/support/ScopedMemoryBuffer.h>
#include <nvs.h>

namespace haus::matter_trust {

#if defined(CONFIG_CUSTOM_ATTESTATION_TRUST_STORE) && CONFIG_CUSTOM_ATTESTATION_TRUST_STORE

class HausAttestationTrustStore final : public chip::Credentials::AttestationTrustStore {
public:
    CHIP_ERROR GetProductAttestationAuthorityCert(const chip::ByteSpan &skid,
                                                  chip::MutableByteSpan &outPaaDerBuffer) const override {
        VerifyOrReturnError(skid.size() == chip::Crypto::kSubjectKeyIdentifierLength, CHIP_ERROR_INVALID_ARGUMENT);
        VerifyOrReturnError(outPaaDerBuffer.size() > 0U, CHIP_ERROR_INVALID_ARGUMENT);
        if (lookupInNamespace("fctry", "haus_paa", skid, outPaaDerBuffer) == CHIP_NO_ERROR) return CHIP_NO_ERROR;
        if (lookupInNamespace(nullptr, "haus_paa", skid, outPaaDerBuffer) == CHIP_NO_ERROR) return CHIP_NO_ERROR;
        // Fail closed: never fall back to CSA test PAA certificates.
        return CHIP_ERROR_CA_CERT_NOT_FOUND;
    }

private:
    static CHIP_ERROR lookupInNamespace(const char *part, const char *ns, const chip::ByteSpan &skid,
                                        chip::MutableByteSpan &outBuf) {
        nvs_handle_t h = 0;
        const esp_err_t openErr =
            part != nullptr ? nvs_open_from_partition(part, ns, NVS_READONLY, &h) : nvs_open(ns, NVS_READONLY, &h);
        if (openErr != ESP_OK) return CHIP_ERROR_CA_CERT_NOT_FOUND;

        // Direct SKID-prefix lookup ("s" + first 6 SKID bytes = 13 chars, fits 15-char NVS key limit)
        // followed by full 20-byte X.509 SKID verification against the loaded DER certificate.
        char key[16];
        std::snprintf(key, sizeof(key), "s%02x%02x%02x%02x%02x%02x", skid[0], skid[1], skid[2], skid[3], skid[4],
                      skid[5]);
        size_t len = outBuf.size();
        CHIP_ERROR result = CHIP_ERROR_CA_CERT_NOT_FOUND;
        if (nvs_get_blob(h, key, outBuf.data(), &len) == ESP_OK && len > 0U && len <= outBuf.size()) {
            uint8_t certSkid[chip::Crypto::kSubjectKeyIdentifierLength]{};
            chip::MutableByteSpan certSkidSpan(certSkid);
            if (chip::Crypto::ExtractSKIDFromX509Cert(chip::ByteSpan(outBuf.data(), len), certSkidSpan) ==
                    CHIP_NO_ERROR &&
                skid.data_equal(certSkidSpan)) {
                outBuf.reduce_size(len);
                result = CHIP_NO_ERROR;
            }
        }
        nvs_close(h);
        return result;
    }
};

inline HausAttestationTrustStore g_paaTrustStore{};

#endif /* CONFIG_CUSTOM_ATTESTATION_TRUST_STORE */

#if defined(CONFIG_CUSTOM_OPERATIONAL_CREDS_ISSUER) && CONFIG_CUSTOM_OPERATIONAL_CREDS_ISSUER

class HausOperationalCredentialsIssuer final : public esp_matter::controller::credentials_issuer,
                                               public chip::Controller::OperationalCredentialsDelegate {
public:
    esp_err_t initialize_credentials_issuer(chip::PersistentStorageDelegate &storage) override {
        mStorage = &storage;
        chip::ASN1::ASN1UniversalTime start{};
        start.Year = 2026;
        start.Month = 1;
        start.Day = 1;
        if (chip::Credentials::ASN1ToChipEpochTime(start, mNotBefore) != CHIP_NO_ERROR) return ESP_FAIL;

        // Load or generate unique per-device P-256 Root CA keypair in encrypted CHIP persistent storage.
        chip::Crypto::P256SerializedKeypair ser{};
        struct SerScrub {
            chip::Crypto::P256SerializedKeypair &s;
            ~SerScrub() { haus::crypto::zeroize(std::span<uint8_t>(s.Bytes(), s.Capacity())); }
        } serScrub{ser};
        uint16_t len = static_cast<uint16_t>(ser.Capacity());
        CHIP_ERROR err = storage.SyncGetKeyValue(kKeyRcacKey, ser.Bytes(), len);
        if (err == CHIP_NO_ERROR) {
            if (ser.SetLength(len) != CHIP_NO_ERROR || mRootKey.Deserialize(ser) != CHIP_NO_ERROR) return ESP_FAIL;
        } else if (err == CHIP_ERROR_PERSISTED_STORAGE_VALUE_NOT_FOUND) {
            if (mRootKey.Initialize(chip::Crypto::ECPKeyTarget::ECDSA) != CHIP_NO_ERROR ||
                mRootKey.Serialize(ser) != CHIP_NO_ERROR ||
                storage.SyncSetKeyValue(kKeyRcacKey, ser.Bytes(), static_cast<uint16_t>(ser.Length())) !=
                    CHIP_NO_ERROR) {
                return ESP_FAIL;
            }
        } else {
            return ESP_FAIL;
        }

        // Load or generate unique per-fabric 16-byte random IPK (never DefaultIpkValue).
        uint16_t ipkLen = sizeof(mIpk);
        err = storage.SyncGetKeyValue(kKeyIpk, mIpk, ipkLen);
        if (err == CHIP_NO_ERROR && ipkLen == sizeof(mIpk)) {
            // Persisted unique IPK loaded.
        } else if (err == CHIP_ERROR_PERSISTED_STORAGE_VALUE_NOT_FOUND) {
            if (chip::Crypto::DRBG_get_bytes(mIpk, sizeof(mIpk)) != CHIP_NO_ERROR ||
                storage.SyncSetKeyValue(kKeyIpk, mIpk, sizeof(mIpk)) != CHIP_NO_ERROR) {
                haus::crypto::zeroize(std::span<uint8_t>(mIpk, sizeof(mIpk)));
                return ESP_FAIL;
            }
        } else {
            haus::crypto::zeroize(std::span<uint8_t>(mIpk, sizeof(mIpk)));
            return ESP_FAIL;
        }

        // Load or generate unique non-zero 64-bit Root CA ID.
        uint16_t idLen = sizeof(mRootId);
        err = storage.SyncGetKeyValue(kKeyRcacId, &mRootId, idLen);
        if (err == CHIP_NO_ERROR && idLen == sizeof(mRootId) && mRootId != 0U) {
            // Persisted Root CA ID loaded.
        } else if (err == CHIP_ERROR_PERSISTED_STORAGE_VALUE_NOT_FOUND) {
            if (chip::Crypto::DRBG_get_bytes(reinterpret_cast<uint8_t *>(&mRootId), sizeof(mRootId)) !=
                CHIP_NO_ERROR) {
                haus::crypto::zeroize(std::span<uint8_t>(mIpk, sizeof(mIpk)));
                return ESP_FAIL;
            }
            mRootId = (mRootId & 0x7fffffffffffffffULL) | 1ULL;
            if (storage.SyncSetKeyValue(kKeyRcacId, &mRootId, sizeof(mRootId)) != CHIP_NO_ERROR) {
                haus::crypto::zeroize(std::span<uint8_t>(mIpk, sizeof(mIpk)));
                return ESP_FAIL;
            }
        } else {
            haus::crypto::zeroize(std::span<uint8_t>(mIpk, sizeof(mIpk)));
            return ESP_FAIL;
        }

        mInitialized = true;
        return ESP_OK;
    }

    chip::Controller::OperationalCredentialsDelegate *get_delegate() override { return this; }

    esp_err_t generate_controller_noc_chain(chip::NodeId nodeId, chip::FabricId fabricId,
                                            chip::Crypto::P256Keypair &keypair, chip::MutableByteSpan &rcac,
                                            chip::MutableByteSpan &icac, chip::MutableByteSpan &noc) override {
        return issueChain(nodeId, fabricId, keypair.Pubkey(), rcac, icac, noc) == CHIP_NO_ERROR ? ESP_OK : ESP_FAIL;
    }

    void SetNodeIdForNextNOCRequest(chip::NodeId nodeId) override {
        mNextNodeId = nodeId;
        mHasNextNodeId = true;
    }

    void SetFabricIdForNextNOCRequest(chip::FabricId fabricId) override { mNextFabricId = fabricId; }

    CHIP_ERROR GenerateNOCChain(const chip::ByteSpan &csrElements, const chip::ByteSpan &csrNonce,
                                const chip::ByteSpan &attestationSignature,
                                const chip::ByteSpan &attestationChallenge, const chip::ByteSpan &dac,
                                const chip::ByteSpan &pai,
                                chip::Callback::Callback<chip::Controller::OnNOCChainGeneration> *onCompletion)
        override {
        VerifyOrReturnError(mInitialized && onCompletion != nullptr, CHIP_ERROR_INCORRECT_STATE);
        (void)csrNonce;
        (void)attestationSignature;
        (void)attestationChallenge;
        (void)dac;
        (void)pai;
        VerifyOrReturnError(mHasNextNodeId && mNextFabricId != 0U, CHIP_ERROR_INVALID_ARGUMENT);
        const chip::NodeId assignedId = mNextNodeId;
        mHasNextNodeId = false;

        chip::TLV::TLVReader reader;
        reader.Init(csrElements);
        if (reader.GetType() == chip::TLV::kTLVType_NotSpecified) ReturnErrorOnFailure(reader.Next());
        ReturnErrorOnFailure(reader.Expect(chip::TLV::kTLVType_Structure, chip::TLV::AnonymousTag()));
        chip::TLV::TLVType container{};
        ReturnErrorOnFailure(reader.EnterContainer(container));
        ReturnErrorOnFailure(reader.Next(chip::TLV::kTLVType_ByteString, chip::TLV::ContextTag(1)));
        chip::ByteSpan csr(reader.GetReadPoint(), reader.GetLength());
        ReturnErrorOnFailure(reader.ExitContainer(container));

        chip::Crypto::P256PublicKey pubkey{};
        ReturnErrorOnFailure(chip::Crypto::VerifyCertificateSigningRequest(csr.data(), csr.size(), pubkey));

        chip::Platform::ScopedMemoryBuffer<uint8_t> nocBuf, rcacBuf;
        VerifyOrReturnError(nocBuf.Alloc(chip::Credentials::kMaxDERCertLength), CHIP_ERROR_NO_MEMORY);
        VerifyOrReturnError(rcacBuf.Alloc(chip::Credentials::kMaxDERCertLength), CHIP_ERROR_NO_MEMORY);
        chip::MutableByteSpan nocSpan(nocBuf.Get(), chip::Credentials::kMaxDERCertLength);
        chip::MutableByteSpan rcacSpan(rcacBuf.Get(), chip::Credentials::kMaxDERCertLength);
        chip::MutableByteSpan icacSpan; // Direct RCAC -> NOC chain (no ICAC).

        ReturnErrorOnFailure(issueChain(assignedId, mNextFabricId, pubkey, rcacSpan, icacSpan, nocSpan));
        chip::Crypto::IdentityProtectionKeySpan ipkSpan(mIpk);
        onCompletion->mCall(onCompletion->mContext, CHIP_NO_ERROR, nocSpan, icacSpan, rcacSpan,
                            chip::MakeOptional(ipkSpan), chip::Optional<chip::NodeId>());
        return CHIP_NO_ERROR;
    }

    chip::ByteSpan ipkSpan() const { return chip::ByteSpan(mIpk, sizeof(mIpk)); }

private:
    static constexpr const char *kKeyRcacKey = "haus/m/rcac_key";
    static constexpr const char *kKeyRcacDer = "haus/m/rcac_der";
    static constexpr const char *kKeyRcacId = "haus/m/rcac_id";
    static constexpr const char *kKeyIpk = "haus/m/ipk";
    static constexpr uint32_t kValiditySec = 315360000U; // 10 years

    static CHIP_ERROR randomSerial(int64_t &out) {
        uint64_t raw = 0U;
        ReturnErrorOnFailure(chip::Crypto::DRBG_get_bytes(reinterpret_cast<uint8_t *>(&raw), sizeof(raw)));
        out = static_cast<int64_t>((raw & 0x7fffffffffffffffULL) | 1ULL);
        return CHIP_NO_ERROR;
    }

    CHIP_ERROR issueChain(chip::NodeId nodeId, chip::FabricId fabricId, const chip::Crypto::P256PublicKey &pubkey,
                          chip::MutableByteSpan &rcac, chip::MutableByteSpan &icac, chip::MutableByteSpan &noc) {
        VerifyOrReturnError(mInitialized && mStorage != nullptr, CHIP_ERROR_UNINITIALIZED);
        icac.reduce_size(0U);

        chip::Credentials::ChipDN rcacDn;
        uint16_t rcacLen = static_cast<uint16_t>(std::min(rcac.size(), static_cast<size_t>(UINT16_MAX)));
        CHIP_ERROR err = mStorage->SyncGetKeyValue(kKeyRcacDer, rcac.data(), rcacLen);
        if (err == CHIP_NO_ERROR) {
            rcac.reduce_size(rcacLen);
            ReturnErrorOnFailure(chip::Credentials::ExtractSubjectDNFromX509Cert(rcac, rcacDn));
        } else if (err == CHIP_ERROR_PERSISTED_STORAGE_VALUE_NOT_FOUND) {
            int64_t serial = 1;
            ReturnErrorOnFailure(randomSerial(serial));
            ReturnErrorOnFailure(rcacDn.AddAttribute_MatterRCACId(mRootId));
            chip::Credentials::X509CertRequestParams req = {serial, mNotBefore, mNotBefore + kValiditySec, rcacDn,
                                                            rcacDn};
            ReturnErrorOnFailure(chip::Credentials::NewRootX509Cert(req, mRootKey, rcac));
            ReturnErrorOnFailure(
                mStorage->SyncSetKeyValue(kKeyRcacDer, rcac.data(), static_cast<uint16_t>(rcac.size())));
        } else {
            return err;
        }

        int64_t nocSerial = 1;
        ReturnErrorOnFailure(randomSerial(nocSerial));
        chip::Credentials::ChipDN nocDn;
        ReturnErrorOnFailure(nocDn.AddAttribute_MatterFabricId(fabricId));
        ReturnErrorOnFailure(nocDn.AddAttribute_MatterNodeId(nodeId));
        chip::Credentials::X509CertRequestParams nocReq = {nocSerial, mNotBefore, mNotBefore + kValiditySec, nocDn,
                                                           rcacDn};
        return chip::Credentials::NewNodeOperationalX509Cert(nocReq, pubkey, mRootKey, noc);
    }

    chip::PersistentStorageDelegate *mStorage = nullptr;
    chip::Crypto::P256Keypair mRootKey{};
    uint8_t mIpk[chip::Crypto::CHIP_CRYPTO_SYMMETRIC_KEY_LENGTH_BYTES]{};
    uint64_t mRootId = 0U;
    uint32_t mNotBefore = 0U;
    chip::NodeId mNextNodeId = 0U;
    chip::FabricId mNextFabricId = 0U;
    bool mHasNextNodeId = false;
    bool mInitialized = false;
};

inline HausOperationalCredentialsIssuer g_credsIssuer{};

#endif /* CONFIG_CUSTOM_OPERATIONAL_CREDS_ISSUER */

inline void installCustomTrust() {
#if defined(CONFIG_CUSTOM_ATTESTATION_TRUST_STORE) && CONFIG_CUSTOM_ATTESTATION_TRUST_STORE
    chip::Credentials::set_custom_attestation_trust_store(&g_paaTrustStore);
#endif
#if defined(CONFIG_CUSTOM_OPERATIONAL_CREDS_ISSUER) && CONFIG_CUSTOM_OPERATIONAL_CREDS_ISSUER
    esp_matter::controller::set_custom_credentials_issuer(&g_credsIssuer);
#endif
}

inline esp_err_t installFabricIpk(chip::Controller::DeviceCommissioner &comm) {
#if defined(CONFIG_CUSTOM_OPERATIONAL_CREDS_ISSUER) && CONFIG_CUSTOM_OPERATIONAL_CREDS_ISSUER
    const chip::FabricIndex fabricIndex = comm.GetFabricIndex();
    if (fabricIndex == chip::kUndefinedFabricIndex) return ESP_FAIL;
    uint8_t cfid[sizeof(uint64_t)]{};
    chip::MutableByteSpan cfidSpan(cfid);
    if (comm.GetCompressedFabricIdBytes(cfidSpan) != CHIP_NO_ERROR) return ESP_FAIL;
    auto *gdp = chip::Credentials::GetGroupDataProvider();
    if (gdp == nullptr) return ESP_FAIL;
    // Purge all upstream esp_matter GroupTesting::InitData test group keysets (0x01a1-0x01a3),
    // test groups (0x0101-0x0103), and DefaultIpkValue before installing our per-fabric CSPRNG IPK.
    if (gdp->RemoveFabric(fabricIndex) != CHIP_NO_ERROR) return ESP_FAIL;
    return chip::Credentials::SetSingleIpkEpochKey(gdp, fabricIndex, g_credsIssuer.ipkSpan(), cfidSpan) ==
                   CHIP_NO_ERROR
               ? ESP_OK
               : ESP_FAIL;
#else
    (void)comm;
    return ESP_OK;
#endif
}

} // namespace haus::matter_trust

#endif
