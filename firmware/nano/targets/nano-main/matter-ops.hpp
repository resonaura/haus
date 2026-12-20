/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
#pragma once

#include "haus/camera.hpp"
#include "matter.h"

#include <cstdio>
#include <cstring>

#include <app/BufferedReadCallback.h>
#include <app/InteractionModelEngine.h>
#include <app/OperationalSessionSetup.h>
#include <app/data-model/EncodableToTLV.h>
#include <esp_matter.h>
#include <esp_matter_client.h>
#include <esp_matter_controller_client.h>
#include <freertos/FreeRTOS.h>
#include <freertos/semphr.h>
#include <platform/CHIPDeviceLayer.h>

namespace haus::matter_adapter {

inline constexpr uint32_t kClusterDescriptor = 0x001DU;
inline constexpr uint32_t kAttrDeviceTypeList = 0x0000U;
inline constexpr uint32_t kAttrServerList = 0x0001U;
inline constexpr uint32_t kClusterOnOff = 0x0006U;
inline constexpr uint32_t kAttrOnOff = 0x0000U;
inline constexpr uint32_t kCmdOff = 0x0000U;
inline constexpr uint32_t kCmdOn = 0x0001U;
inline constexpr size_t kMaxActiveSubs = 8U;

class HausSubscribeOp;

class EmptyStructTlv final : public chip::app::DataModel::EncodableToTLV {
public:
    CHIP_ERROR EncodeTo(chip::TLV::TLVWriter &writer, chip::TLV::Tag tag) const override {
        chip::TLV::TLVType outer{};
        ReturnErrorOnFailure(writer.StartContainer(tag, chip::TLV::kTLVType_Structure, outer));
        return writer.EndContainer(outer);
    }
};

struct SubSlot {
    uint64_t nodeId = 0U;
    uint16_t endpointId = 0U;
    bool pending = false;
    chip::app::ReadClient *client = nullptr;
    HausSubscribeOp *op = nullptr;
};

struct MatterState {
    bool ready = false;
    uint64_t fabricId = 0U;
    uint64_t controllerNodeId = 0U;

    SemaphoreHandle_t opMutex = nullptr;
    SemaphoreHandle_t commSem = nullptr;
    SemaphoreHandle_t ioSem = nullptr;
    SemaphoreHandle_t removeSem = nullptr;

    uint32_t commSeq = 0U;
    uint64_t commNodeId = 0U;
    uint32_t commPin = 0U;
    uint16_t commDisc = 0U;
    bool commInFlight = false;
    bool commSuccess = false;
    haus_net_addr_t commPeerAddr{};

    uint32_t ioSeq = 0U;
    bool ioOk = false;
    bool readGotBool = false;
    bool readBoolVal = false;
    bool removeInFlight = false;
    bool removeOk = false;
    uint64_t removeNodeId = 0U;

    uint32_t evDeviceTypes[16]{};
    size_t evDeviceTypeCount = 0U;
    uint32_t evClusterIds[32]{};
    size_t evClusterIdCount = 0U;
    bool evCameraDetected = false;
    bool evTruncated = false;

    SubSlot subs[kMaxActiveSubs]{};
    haus_matter_report_fn reportCb = nullptr;
    void *reportCtx = nullptr;
};

inline MatterState g_matter{};

inline void chipIpToHausAddr(const chip::Inet::IPAddress &ip, uint16_t port, chip::Inet::InterfaceId iface,
                             haus_net_addr_t &out) {
    std::memset(&out, 0, sizeof out);
    if (ip.IsIPv4()) {
        const auto *b = reinterpret_cast<const uint8_t *>(&ip.Addr[3]);
        out = haus_addr_ipv4(b[0], b[1], b[2], b[3], port);
    } else if (ip.IsIPv6()) {
        uint8_t v6[16]{};
        std::memcpy(v6, ip.Addr, sizeof v6);
        const auto *nif = iface.GetPlatformInterface();
        const uint32_t scope =
            ip.IsIPv6LinkLocal() ? (nif != nullptr ? static_cast<uint32_t>(nif->num) + 1U : 1U) : 0U;
        out = haus_addr_ipv6(v6, scope, port);
    }
}

class HausCommissioningDelegate final : public chip::Controller::DevicePairingDelegate,
                                        public chip::Controller::DeviceDiscoveryDelegate {
public:
    void OnDiscoveredDevice(const chip::Dnssd::CommissionNodeData &nodeData) override {
        if (!g_matter.commInFlight || nodeData.commissioningMode == 0U || nodeData.numIPs == 0U) return;
        if (nodeData.longDiscriminator != g_matter.commDisc) return;
        auto *comm = esp_matter::controller::matter_controller_client::get_instance().get_commissioner();
        if (!comm) return;
        comm->RegisterDeviceDiscoveryDelegate(nullptr);
        const chip::Inet::IPAddress &ip = nodeData.ipAddress[0];
        chipIpToHausAddr(ip, nodeData.port, nodeData.interfaceId, g_matter.commPeerAddr);
        chip::Inet::InterfaceId iface =
            ip.IsIPv6LinkLocal() ? nodeData.interfaceId : chip::Inet::InterfaceId::Null();
        chip::Transport::PeerAddress peer = chip::Transport::PeerAddress::UDP(ip, nodeData.port, iface);
        chip::RendezvousParameters rparams =
            chip::RendezvousParameters().SetSetupPINCode(g_matter.commPin).SetPeerAddress(peer);
        chip::Controller::CommissioningParameters cparams;
        if (comm->PairDevice(g_matter.commNodeId, rparams, cparams) != CHIP_NO_ERROR) {
            comm->RegisterPairingDelegate(nullptr);
            g_matter.commInFlight = false;
            g_matter.commSuccess = false;
            if (g_matter.commSem) xSemaphoreGive(g_matter.commSem);
        }
    }

    void OnPairingComplete(CHIP_ERROR err) override {
        if (err != CHIP_NO_ERROR && g_matter.commInFlight) {
            auto *comm = esp_matter::controller::matter_controller_client::get_instance().get_commissioner();
            if (comm) comm->RegisterPairingDelegate(nullptr);
            g_matter.commInFlight = false;
            g_matter.commSuccess = false;
            if (g_matter.commSem) xSemaphoreGive(g_matter.commSem);
        }
    }

    void OnCommissioningSuccess(chip::PeerId) override {
        auto *comm = esp_matter::controller::matter_controller_client::get_instance().get_commissioner();
        if (comm) comm->RegisterPairingDelegate(nullptr);
        if (g_matter.commInFlight) {
            g_matter.commInFlight = false;
            g_matter.commSuccess = true;
            if (g_matter.commSem) xSemaphoreGive(g_matter.commSem);
        }
    }

    void OnCommissioningFailure(
        chip::PeerId, CHIP_ERROR err, chip::Controller::CommissioningStage stage,
        chip::Optional<chip::Credentials::AttestationVerificationResult> attErr) override {
        auto *comm = esp_matter::controller::matter_controller_client::get_instance().get_commissioner();
        if (comm) comm->RegisterPairingDelegate(nullptr);
        std::printf("haus matter commissioning failed stage=%u err=%lu att=%d\n", static_cast<unsigned>(stage),
                    static_cast<unsigned long>(err.AsInteger()),
                    attErr.HasValue() ? static_cast<int>(attErr.Value()) : -1);
        if (g_matter.commInFlight) {
            g_matter.commInFlight = false;
            g_matter.commSuccess = false;
            if (g_matter.commSem) xSemaphoreGive(g_matter.commSem);
        }
    }
};

inline HausCommissioningDelegate g_commDelegate{};

inline void decodeDescriptorAttr(const chip::app::ConcreteDataAttributePath &path, chip::TLV::TLVReader *data) {
    if (!data || path.mClusterId != kClusterDescriptor) return;
    if (path.mAttributeId == kAttrDeviceTypeList) {
        chip::TLV::TLVType outer{};
        if (data->EnterContainer(outer) != CHIP_NO_ERROR) return;
        while (data->Next() == CHIP_NO_ERROR) {
            chip::TLV::TLVType elem{};
            if (data->EnterContainer(elem) != CHIP_NO_ERROR) continue;
            while (data->Next() == CHIP_NO_ERROR) {
                if (data->GetTag() == chip::TLV::ContextTag(0U)) {
                    uint32_t dt = 0U;
                    if (data->Get(dt) == CHIP_NO_ERROR) {
                        for (const uint32_t camDt : haus::camera::kDeviceTypes)
                            if (camDt == dt) g_matter.evCameraDetected = true;
                        if (g_matter.evDeviceTypeCount < 16U) g_matter.evDeviceTypes[g_matter.evDeviceTypeCount++] = dt;
                        else g_matter.evTruncated = true;
                    }
                }
            }
            (void)data->ExitContainer(elem);
        }
        (void)data->ExitContainer(outer);
    } else if (path.mAttributeId == kAttrServerList) {
        chip::TLV::TLVType outer{};
        if (data->EnterContainer(outer) != CHIP_NO_ERROR) return;
        while (data->Next() == CHIP_NO_ERROR) {
            uint32_t cid = 0U;
            if (data->Get(cid) == CHIP_NO_ERROR) {
                for (const uint32_t camCid : haus::camera::kClusters)
                    if (camCid == cid) g_matter.evCameraDetected = true;
                if (g_matter.evClusterIdCount < 32U) g_matter.evClusterIds[g_matter.evClusterIdCount++] = cid;
                else g_matter.evTruncated = true;
            }
        }
        (void)data->ExitContainer(outer);
    }
}

class HausReadOp final : public chip::app::ReadClient::Callback {
public:
    enum class Mode { Descriptor, OnOff };
    HausReadOp(Mode mode, uint16_t endpointId, uint32_t seq)
        : mMode(mode), mEndpoint(endpointId), mSeq(seq), mBuffered(*this), mOnConn(onConn, this),
          mOnFail(onFail, this) {}

    esp_err_t start(uint64_t nodeId) {
        auto *comm = esp_matter::controller::matter_controller_client::get_instance().get_commissioner();
        if (!comm || comm->GetConnectedDevice(nodeId, &mOnConn, &mOnFail) != CHIP_NO_ERROR) {
            chip::Platform::Delete(this);
            return ESP_FAIL;
        }
        return ESP_OK;
    }

    void OnAttributeData(const chip::app::ConcreteDataAttributePath &path, chip::TLV::TLVReader *data,
                         const chip::app::StatusIB &status) override {
        if (!status.IsSuccess() || !data || mSeq != g_matter.ioSeq) return;
        if (mMode == Mode::Descriptor) {
            decodeDescriptorAttr(path, data);
        } else if (path.mClusterId == kClusterOnOff && path.mAttributeId == kAttrOnOff) {
            bool v = false;
            if (data->Get(v) == CHIP_NO_ERROR) {
                g_matter.readBoolVal = v;
                g_matter.readGotBool = true;
            }
        }
    }

    void OnDone(chip::app::ReadClient *client) override {
        if (client) chip::Platform::Delete(client);
        if (mSeq == g_matter.ioSeq && g_matter.ioSem) xSemaphoreGive(g_matter.ioSem);
        chip::Platform::Delete(this);
    }

private:
    static void onConn(void *ctx, chip::Messaging::ExchangeManager &exMgr, const chip::SessionHandle &session) {
        auto *self = static_cast<HausReadOp *>(ctx);
        chip::OperationalDeviceProxy proxy(&exMgr, session);
        chip::app::AttributePathParams paths[2];
        size_t count = 0U;
        if (self->mMode == Mode::Descriptor) {
            paths[0] = chip::app::AttributePathParams(chip::kInvalidEndpointId, kClusterDescriptor,
                                                      kAttrDeviceTypeList);
            paths[1] = chip::app::AttributePathParams(chip::kInvalidEndpointId, kClusterDescriptor, kAttrServerList);
            count = 2U;
        } else {
            paths[0] = chip::app::AttributePathParams(self->mEndpoint, kClusterOnOff, kAttrOnOff);
            count = 1U;
        }
        if (esp_matter::client::interaction::read::send_request(&proxy, paths, count, nullptr, 0U, self->mBuffered,
                                                                false) != ESP_OK) {
            if (self->mSeq == g_matter.ioSeq && g_matter.ioSem) xSemaphoreGive(g_matter.ioSem);
            chip::Platform::Delete(self);
        }
    }

    static void onFail(void *ctx, const chip::ScopedNodeId &, CHIP_ERROR) {
        auto *self = static_cast<HausReadOp *>(ctx);
        if (self->mSeq == g_matter.ioSeq && g_matter.ioSem) xSemaphoreGive(g_matter.ioSem);
        chip::Platform::Delete(self);
    }

    Mode mMode;
    uint16_t mEndpoint;
    uint32_t mSeq;
    chip::app::BufferedReadCallback mBuffered;
    chip::Callback::Callback<chip::OnDeviceConnected> mOnConn;
    chip::Callback::Callback<chip::OnDeviceConnectionFailure> mOnFail;
};

class HausInvokeOp final {
public:
    HausInvokeOp(uint16_t ep, uint32_t cmdId, uint32_t seq)
        : mEp(ep), mCmdId(cmdId), mSeq(seq), mOnConn(onConn, this), mOnFail(onFail, this) {}

    esp_err_t start(uint64_t nodeId) {
        auto *comm = esp_matter::controller::matter_controller_client::get_instance().get_commissioner();
        if (!comm || comm->GetConnectedDevice(nodeId, &mOnConn, &mOnFail) != CHIP_NO_ERROR) {
            chip::Platform::Delete(this);
            return ESP_FAIL;
        }
        return ESP_OK;
    }

private:
    static void onConn(void *ctx, chip::Messaging::ExchangeManager &exMgr, const chip::SessionHandle &session) {
        auto *self = static_cast<HausInvokeOp *>(ctx);
        const uint32_t seq = self->mSeq;
        chip::OperationalDeviceProxy proxy(&exMgr, session);
        chip::app::CommandPathParams path{self->mEp, 0U, kClusterOnOff, self->mCmdId,
                                          chip::app::CommandPathFlags::kEndpointIdValid};
        EmptyStructTlv empty{};
        void *seqCtx = reinterpret_cast<void *>(static_cast<uintptr_t>(seq));
        const esp_err_t err = esp_matter::client::interaction::invoke::send_request(
            seqCtx, &proxy, path, empty,
            [](void *c, const chip::app::ConcreteCommandPath &, const chip::app::StatusIB &st,
               chip::TLV::TLVReader *) {
                if (static_cast<uint32_t>(reinterpret_cast<uintptr_t>(c)) != g_matter.ioSeq) return;
                g_matter.ioOk = st.IsSuccess();
                if (g_matter.ioSem) xSemaphoreGive(g_matter.ioSem);
            },
            [](void *c, CHIP_ERROR) {
                if (static_cast<uint32_t>(reinterpret_cast<uintptr_t>(c)) != g_matter.ioSeq) return;
                g_matter.ioOk = false;
                if (g_matter.ioSem) xSemaphoreGive(g_matter.ioSem);
            },
            chip::NullOptional);
        if (err != ESP_OK && seq == g_matter.ioSeq) {
            g_matter.ioOk = false;
            if (g_matter.ioSem) xSemaphoreGive(g_matter.ioSem);
        }
        chip::Platform::Delete(self);
    }

    static void onFail(void *ctx, const chip::ScopedNodeId &, CHIP_ERROR) {
        auto *self = static_cast<HausInvokeOp *>(ctx);
        if (self->mSeq == g_matter.ioSeq) {
            g_matter.ioOk = false;
            if (g_matter.ioSem) xSemaphoreGive(g_matter.ioSem);
        }
        chip::Platform::Delete(self);
    }

    uint16_t mEp;
    uint32_t mCmdId;
    uint32_t mSeq;
    chip::Callback::Callback<chip::OnDeviceConnected> mOnConn;
    chip::Callback::Callback<chip::OnDeviceConnectionFailure> mOnFail;
};

class HausSubscribeOp final : public chip::app::ReadClient::Callback {
public:
    HausSubscribeOp(uint64_t nodeId, uint16_t ep)
        : mNodeId(nodeId), mEp(ep), mBuffered(*this), mOnConn(onConn, this), mOnFail(onFail, this) {}

    void cancel() {
        mCancelled = true;
        mOnConn.Cancel();
        mOnFail.Cancel();
    }

    esp_err_t start() {
        auto *comm = esp_matter::controller::matter_controller_client::get_instance().get_commissioner();
        if (!comm || comm->GetConnectedDevice(mNodeId, &mOnConn, &mOnFail) != CHIP_NO_ERROR) {
            clearReservedSlot(this);
            chip::Platform::Delete(this);
            return ESP_FAIL;
        }
        return ESP_OK;
    }

    void OnAttributeData(const chip::app::ConcreteDataAttributePath &path, chip::TLV::TLVReader *data,
                         const chip::app::StatusIB &status) override {
        if (mCancelled) return;
        bool v = false;
        if (status.IsSuccess() && path.mClusterId == kClusterOnOff && path.mAttributeId == kAttrOnOff && data &&
            data->Get(v) == CHIP_NO_ERROR && g_matter.reportCb != nullptr) {
            g_matter.reportCb(g_matter.reportCtx, mNodeId, path.mEndpointId, v);
        }
    }

    void OnDone(chip::app::ReadClient *client) override {
        clearSlotByClientOrOp(client, this);
        if (client) chip::Platform::Delete(client);
        if (!mCancelled) chip::Platform::Delete(this);
    }

private:
    static void clearReservedSlot(HausSubscribeOp *self) {
        for (auto &slot : g_matter.subs) {
            if (slot.op == self) slot = SubSlot{};
        }
    }

    static void clearSlotByClientOrOp(chip::app::ReadClient *client, HausSubscribeOp *self) {
        for (auto &slot : g_matter.subs) {
            if ((client != nullptr && slot.client == client) || (self != nullptr && slot.op == self)) slot = SubSlot{};
        }
    }

    static void onConn(void *ctx, chip::Messaging::ExchangeManager &exMgr, const chip::SessionHandle &session) {
        auto *self = static_cast<HausSubscribeOp *>(ctx);
        if (self->mCancelled) {
            clearReservedSlot(self);
            chip::Platform::Delete(self);
            return;
        }
        SubSlot *targetSlot = nullptr;
        for (auto &slot : g_matter.subs) {
            if (slot.op == self) {
                targetSlot = &slot;
                break;
            }
        }
        if (!targetSlot) {
            for (auto &slot : g_matter.subs) {
                if (slot.client == nullptr && !slot.pending) {
                    targetSlot = &slot;
                    break;
                }
            }
        }
        if (!targetSlot) {
            chip::Platform::Delete(self);
            return;
        }
        chip::app::AttributePathParams path(self->mEp, kClusterOnOff, kAttrOnOff);
        auto *client = chip::Platform::New<chip::app::ReadClient>(
            chip::app::InteractionModelEngine::GetInstance(), &exMgr, self->mBuffered,
            chip::app::ReadClient::InteractionType::Subscribe);
        if (!client) {
            *targetSlot = SubSlot{};
            chip::Platform::Delete(self);
            return;
        }
        chip::app::ReadPrepareParams params(session);
        params.mpAttributePathParamsList = &path;
        params.mAttributePathParamsListSize = 1U;
        params.mMinIntervalFloorSeconds = 1U;
        params.mMaxIntervalCeilingSeconds = 60U;
        params.mKeepSubscriptions = true;
        if (client->SendAutoResubscribeRequest(std::move(params)) != CHIP_NO_ERROR) {
            *targetSlot = SubSlot{};
            chip::Platform::Delete(client);
            chip::Platform::Delete(self);
            return;
        }
        *targetSlot = {self->mNodeId, self->mEp, false, client, self};
    }

    static void onFail(void *ctx, const chip::ScopedNodeId &, CHIP_ERROR) {
        auto *self = static_cast<HausSubscribeOp *>(ctx);
        clearReservedSlot(self);
        chip::Platform::Delete(self);
    }

    uint64_t mNodeId;
    uint16_t mEp;
    bool mCancelled = false;
    chip::app::BufferedReadCallback mBuffered;
    chip::Callback::Callback<chip::OnDeviceConnected> mOnConn;
    chip::Callback::Callback<chip::OnDeviceConnectionFailure> mOnFail;
};

} // namespace haus::matter_adapter
