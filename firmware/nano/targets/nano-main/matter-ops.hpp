/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
#pragma once

#include "haus/camera.hpp"
#include "matter-im.hpp"
#include "matter.h"

#include <algorithm>
#include <cstdio>
#include <cstring>

#include <app/BufferedReadCallback.h>
#include <app/InteractionModelEngine.h>
#include <app/OperationalSessionSetup.h>
#include <app/WriteClient.h>
#include <esp_matter.h>
#include <esp_matter_client.h>
#include <esp_matter_controller_client.h>
#include <esp_timer.h>
#include <freertos/FreeRTOS.h>
#include <freertos/semphr.h>
#include <platform/CHIPDeviceLayer.h>

namespace haus::matter_adapter {

inline constexpr size_t kMaxActiveSubs = 8U;
inline constexpr size_t kMaxSubPaths = 16U;

class HausSubscribeOp;

struct SubSlot {
    uint64_t nodeId = 0U;
    bool pending = false;
    bool healthy = false;
    chip::app::ReadClient *client = nullptr;
    HausSubscribeOp *op = nullptr;
};

struct MatterState {
    bool ready = false;
    uint64_t fabricId = 0U;
    uint64_t controllerNodeId = 0U;

    SemaphoreHandle_t commMutex = nullptr;
    SemaphoreHandle_t ioMutex = nullptr;
    SemaphoreHandle_t commSem = nullptr;
    SemaphoreHandle_t ioSem = nullptr;
    SemaphoreHandle_t removeSem = nullptr;

    uint32_t commSeq = 0U;
    uint64_t commNodeId = 0U;
    uint32_t commPin = 0U;
    uint16_t commDisc = 0U;
    bool commShortDisc = false;
    bool commInFlight = false;
    bool commSuccess = false;
    bool commCancelled = false;
    haus_matter_comm_err_t commErr = HAUS_MATTER_COMM_OK;
    haus_net_addr_t commPeerAddr{};

    uint32_t ioSeq = 0U;
    bool ioOk = false;
    uint32_t readCapMask = 0U;
    haus_matter_read_result_t readRes{};
    bool removeInFlight = false;
    bool removeOk = false;
    uint64_t removeNodeId = 0U;

    haus_matter_ep_desc_t evEndpoints[HAUS_MATTER_MAX_NODE_EPS]{};
    size_t evEndpointCount = 0U;
    bool evCameraDetected = false;
    bool evTruncated = false;

    SubSlot subs[kMaxActiveSubs]{};
    haus_matter_report_fn reportCb = nullptr;
    void *reportCtx = nullptr;
    haus_matter_event_fn eventCb = nullptr;
    void *eventCtx = nullptr;
};

inline MatterState g_matter{};

inline uint64_t monoMsNow() { return static_cast<uint64_t>(esp_timer_get_time() / 1000LL); }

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

inline bool hausAddrToChipIp(const haus_net_addr_t &addr, chip::Inet::IPAddress &outIp) {
    char ipBuf[48]{};
    if (!haus_net_addr_format(&addr, ipBuf, sizeof ipBuf)) return false;
    return chip::Inet::IPAddress::FromString(ipBuf, outIp);
}

inline const chip::Inet::IPAddress &pickBestIp(const chip::Dnssd::CommissionNodeData &d) {
    for (size_t i = 0U; i < d.numIPs; ++i)
        if (d.ipAddress[i].IsIPv4()) return d.ipAddress[i];
    for (size_t i = 0U; i < d.numIPs; ++i)
        if (d.ipAddress[i].IsIPv6ULA() || d.ipAddress[i].IsIPv6GlobalUnicast()) return d.ipAddress[i];
    return d.ipAddress[0];
}

class HausCommissioningDelegate final : public chip::Controller::DevicePairingDelegate,
                                        public chip::Controller::DeviceDiscoveryDelegate {
public:
    void OnDiscoveredDevice(const chip::Dnssd::CommissionNodeData &nodeData) override {
        if (!g_matter.commInFlight || g_matter.commCancelled || nodeData.commissioningMode == 0U ||
            nodeData.numIPs == 0U)
            return;
        const bool match = g_matter.commShortDisc
                               ? (((nodeData.longDiscriminator >> 8U) & 0x0FU) == g_matter.commDisc)
                               : (nodeData.longDiscriminator == g_matter.commDisc);
        if (!match) return;
        auto *comm = esp_matter::controller::matter_controller_client::get_instance().get_commissioner();
        if (!comm) return;
        // Pre-PASE camera gate from mDNS TXT DT before starting PASE session.
        for (const uint32_t camDt : haus::camera::kDeviceTypes) {
            if (camDt == nodeData.deviceType) {
                comm->RegisterDeviceDiscoveryDelegate(nullptr);
                comm->RegisterPairingDelegate(nullptr);
                g_matter.commInFlight = false;
                g_matter.commSuccess = false;
                g_matter.commErr = HAUS_MATTER_COMM_CAMERA_REFUSED;
                if (g_matter.commSem) xSemaphoreGive(g_matter.commSem);
                return;
            }
        }
        comm->RegisterDeviceDiscoveryDelegate(nullptr);
        const chip::Inet::IPAddress &ip = pickBestIp(nodeData);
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
            g_matter.commErr = HAUS_MATTER_COMM_PASE_FAILED;
            if (g_matter.commSem) xSemaphoreGive(g_matter.commSem);
        }
    }

    void OnPairingComplete(CHIP_ERROR err) override {
        if (err != CHIP_NO_ERROR && g_matter.commInFlight) {
            auto *comm = esp_matter::controller::matter_controller_client::get_instance().get_commissioner();
            if (comm) {
                comm->RegisterPairingDelegate(nullptr);
                (void)comm->StopPairing(g_matter.commNodeId);
            }
            g_matter.commInFlight = false;
            g_matter.commSuccess = false;
            g_matter.commErr = HAUS_MATTER_COMM_PASE_FAILED;
            if (g_matter.commSem) xSemaphoreGive(g_matter.commSem);
        }
    }

    void OnCommissioningSuccess(chip::PeerId) override {
        auto *comm = esp_matter::controller::matter_controller_client::get_instance().get_commissioner();
        if (comm) comm->RegisterPairingDelegate(nullptr);
        if (g_matter.commInFlight) {
            g_matter.commInFlight = false;
            g_matter.commSuccess = true;
            g_matter.commErr = HAUS_MATTER_COMM_OK;
            if (g_matter.commSem) xSemaphoreGive(g_matter.commSem);
        }
    }

    void OnCommissioningFailure(
        chip::PeerId, CHIP_ERROR err, chip::Controller::CommissioningStage stage,
        chip::Optional<chip::Credentials::AttestationVerificationResult> attErr) override {
        auto *comm = esp_matter::controller::matter_controller_client::get_instance().get_commissioner();
        if (comm) {
            comm->RegisterPairingDelegate(nullptr);
            (void)comm->StopPairing(g_matter.commNodeId);
        }
        std::printf("haus matter commissioning failed stage=%u err=%lu att=%d\n", static_cast<unsigned>(stage),
                    static_cast<unsigned long>(err.AsInteger()),
                    attErr.HasValue() ? static_cast<int>(attErr.Value()) : -1);
        if (g_matter.commInFlight) {
            g_matter.commInFlight = false;
            g_matter.commSuccess = false;
            if (attErr.HasValue() && attErr.Value() != chip::Credentials::AttestationVerificationResult::kSuccess) {
                g_matter.commErr = HAUS_MATTER_COMM_ATTESTATION_FAILED;
            } else if (stage == chip::Controller::CommissioningStage::kFindOperationalForCommissioningComplete ||
                       stage == chip::Controller::CommissioningStage::kFindOperationalForStayActive) {
                g_matter.commErr = HAUS_MATTER_COMM_CASE_FAILED;
            } else {
                g_matter.commErr = HAUS_MATTER_COMM_INTERNAL;
            }
            if (g_matter.commSem) xSemaphoreGive(g_matter.commSem);
        }
    }
};

inline HausCommissioningDelegate g_commDelegate{};

inline haus_matter_ep_desc_t *findOrAddEndpoint(uint16_t epId) {
    if (epId == 0U) return nullptr; // Endpoint 0 is root node (still scanned for camera signals).
    for (size_t i = 0U; i < g_matter.evEndpointCount; ++i)
        if (g_matter.evEndpoints[i].endpoint_id == epId) return &g_matter.evEndpoints[i];
    if (g_matter.evEndpointCount >= HAUS_MATTER_MAX_NODE_EPS) {
        g_matter.evTruncated = true;
        return nullptr;
    }
    auto &slot = g_matter.evEndpoints[g_matter.evEndpointCount++];
    slot = haus_matter_ep_desc_t{epId, 0U, 0U, 0U};
    return &slot;
}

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
                        if (auto *ep = findOrAddEndpoint(path.mEndpointId)) {
                            if (ep->device_type == 0U) ep->device_type = dt;
                        }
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
                if (auto *ep = findOrAddEndpoint(path.mEndpointId)) {
                    ep->cap_mask |= haus::matter::capMaskForCluster(cid, ep->device_type);
                }
            }
        }
        (void)data->ExitContainer(outer);
    }
}

class HausReadOp final : public chip::app::ReadClient::Callback {
public:
    enum class Mode { Descriptor, State };
    HausReadOp(Mode mode, uint16_t endpointId, uint32_t capMask, uint32_t seq)
        : mMode(mode), mEndpoint(endpointId), mCapMask(capMask), mSeq(seq), mBuffered(*this), mOnConn(onConn, this),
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
        } else {
            uint8_t prop = 0U;
            int32_t val = 0;
            if (decodeMatterAttrToProp(path, *data, mCapMask, prop, val)) {
                auto &r = g_matter.readRes;
                for (uint8_t i = 0U; i < r.count; ++i) {
                    if (r.props[i] == prop) {
                        r.vals[i] = val;
                        return;
                    }
                }
                if (r.count < HAUS_MATTER_MAX_READ_PROPS) {
                    r.props[r.count] = prop;
                    r.vals[r.count] = val;
                    ++r.count;
                }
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
        chip::app::AttributePathParams paths[8];
        size_t count = 0U;
        if (self->mMode == Mode::Descriptor) {
            paths[0] = chip::app::AttributePathParams(chip::kInvalidEndpointId, kClusterDescriptor,
                                                      kAttrDeviceTypeList);
            paths[1] = chip::app::AttributePathParams(chip::kInvalidEndpointId, kClusterDescriptor, kAttrServerList);
            count = 2U;
        } else {
            count = buildAttrPathsForEp(self->mEndpoint, self->mCapMask, paths, 8U);
            if (count == 0U) {
                paths[0] = chip::app::AttributePathParams(self->mEndpoint, kClusterOnOff, kAttrOnOff);
                count = 1U;
            }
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
    uint32_t mCapMask;
    uint32_t mSeq;
    chip::app::BufferedReadCallback mBuffered;
    chip::Callback::Callback<chip::OnDeviceConnected> mOnConn;
    chip::Callback::Callback<chip::OnDeviceConnectionFailure> mOnFail;
};

class HausCmdOp final : public chip::app::WriteClient::Callback {
public:
    HausCmdOp(uint16_t ep, uint16_t cmdId, int32_t arg, uint32_t seq)
        : mEp(ep), mCmdId(cmdId), mArg(arg), mSeq(seq), mOnConn(onConn, this), mOnFail(onFail, this) {}

    esp_err_t start(uint64_t nodeId) {
        auto *comm = esp_matter::controller::matter_controller_client::get_instance().get_commissioner();
        if (!comm || comm->GetConnectedDevice(nodeId, &mOnConn, &mOnFail) != CHIP_NO_ERROR) {
            chip::Platform::Delete(this);
            return ESP_FAIL;
        }
        return ESP_OK;
    }

    void OnResponse(const chip::app::WriteClient *, const chip::app::ConcreteDataAttributePath &,
                    chip::app::StatusIB status) override {
        if (mSeq == g_matter.ioSeq) g_matter.ioOk = status.IsSuccess();
    }
    void OnError(const chip::app::WriteClient *, CHIP_ERROR) override {
        if (mSeq == g_matter.ioSeq) g_matter.ioOk = false;
    }
    void OnDone(chip::app::WriteClient *client) override {
        if (client) chip::Platform::Delete(client);
        if (mSeq == g_matter.ioSeq && g_matter.ioSem) xSemaphoreGive(g_matter.ioSem);
        chip::Platform::Delete(this);
    }

private:
    static void finishInvokeFail(uint32_t seq) {
        if (seq == g_matter.ioSeq) {
            g_matter.ioOk = false;
            if (g_matter.ioSem) xSemaphoreGive(g_matter.ioSem);
        }
    }

    static void onConn(void *ctx, chip::Messaging::ExchangeManager &exMgr, const chip::SessionHandle &session) {
        auto *self = static_cast<HausCmdOp *>(ctx);
        const uint32_t seq = self->mSeq;
        // Attribute-write commands (Thermostat setpoint/mode, Fan speed).
        if (self->mCmdId == HAUS_CMD_SET_THERMOSTAT_TEMP || self->mCmdId == HAUS_CMD_SET_THERMOSTAT_MODE ||
            self->mCmdId == HAUS_CMD_SET_FAN_SPEED) {
            auto *wc = chip::Platform::New<chip::app::WriteClient>(&exMgr, self, chip::NullOptional, false);
            if (!wc) {
                finishInvokeFail(seq);
                chip::Platform::Delete(self);
                return;
            }
            CHIP_ERROR werr = CHIP_ERROR_INVALID_ARGUMENT;
            if (self->mCmdId == HAUS_CMD_SET_THERMOSTAT_TEMP) {
                const auto v = static_cast<int16_t>(std::clamp<int32_t>(self->mArg, 500, 3500));
                werr = wc->EncodeAttribute(
                    chip::app::AttributePathParams(self->mEp, haus::matter::kClusterThermostat, kAttrThermHeatSetpoint), v);
            } else if (self->mCmdId == HAUS_CMD_SET_THERMOSTAT_MODE) {
                const auto v = static_cast<uint8_t>(std::clamp<int32_t>(self->mArg, 0, 5));
                werr = wc->EncodeAttribute(
                    chip::app::AttributePathParams(self->mEp, haus::matter::kClusterThermostat, kAttrThermSysMode), v);
            } else {
                const auto v = static_cast<uint8_t>(std::clamp<int32_t>(self->mArg, 0, 100));
                werr = wc->EncodeAttribute(
                    chip::app::AttributePathParams(self->mEp, haus::matter::kClusterFanControl, kAttrFanPercentSetting), v);
            }
            if (werr != CHIP_NO_ERROR || wc->SendWriteRequest(session) != CHIP_NO_ERROR) {
                chip::Platform::Delete(wc);
                finishInvokeFail(seq);
                chip::Platform::Delete(self);
            }
            return;
        }

        chip::OperationalDeviceProxy proxy(&exMgr, session);
        void *seqCtx = reinterpret_cast<void *>(static_cast<uintptr_t>(seq));
        auto okCb = [](void *c, const chip::app::ConcreteCommandPath &, const chip::app::StatusIB &st,
                       chip::TLV::TLVReader *) {
            if (static_cast<uint32_t>(reinterpret_cast<uintptr_t>(c)) != g_matter.ioSeq) return;
            g_matter.ioOk = st.IsSuccess();
            if (g_matter.ioSem) xSemaphoreGive(g_matter.ioSem);
        };
        auto errCb = [](void *c, CHIP_ERROR) {
            if (static_cast<uint32_t>(reinterpret_cast<uintptr_t>(c)) != g_matter.ioSeq) return;
            g_matter.ioOk = false;
            if (g_matter.ioSem) xSemaphoreGive(g_matter.ioSem);
        };

        esp_err_t err = ESP_FAIL;
        if (self->mCmdId == HAUS_CMD_SET_ON_OFF) {
            chip::app::CommandPathParams path{self->mEp, 0U, kClusterOnOff, self->mArg != 0 ? kCmdOn : kCmdOff,
                                              chip::app::CommandPathFlags::kEndpointIdValid};
            EmptyStructTlv pl{};
            err = esp_matter::client::interaction::invoke::send_request(seqCtx, &proxy, path, pl, okCb, errCb,
                                                                        chip::NullOptional);
        } else if (self->mCmdId == HAUS_CMD_SET_LEVEL) {
            chip::app::CommandPathParams path{self->mEp, 0U, haus::matter::kClusterLevelControl,
                                              kCmdMoveToLevelWithOnOff, chip::app::CommandPathFlags::kEndpointIdValid};
            const auto lvl = static_cast<uint8_t>(std::clamp<int32_t>(self->mArg, 0, 254));
            MoveToLevelTlv pl(lvl);
            err = esp_matter::client::interaction::invoke::send_request(seqCtx, &proxy, path, pl, okCb, errCb,
                                                                        chip::NullOptional);
        } else if (self->mCmdId == HAUS_CMD_SET_COLOR_TEMP) {
            chip::app::CommandPathParams path{self->mEp, 0U, haus::matter::kClusterColorControl, kCmdMoveToColorTemp,
                                              chip::app::CommandPathFlags::kEndpointIdValid};
            const uint32_t k = static_cast<uint32_t>(std::clamp<int32_t>(self->mArg, 1500, 9000));
            MoveToColorTempTlv pl(static_cast<uint16_t>(1000000U / k));
            err = esp_matter::client::interaction::invoke::send_request(seqCtx, &proxy, path, pl, okCb, errCb,
                                                                        chip::NullOptional);
        } else if (self->mCmdId == HAUS_CMD_SET_COLOR_HSV) {
            chip::app::CommandPathParams path{self->mEp, 0U, haus::matter::kClusterColorControl, kCmdMoveToHueAndSat,
                                              chip::app::CommandPathFlags::kEndpointIdValid};
            const uint8_t hue = static_cast<uint8_t>((((self->mArg >> 8) & 0x1FF) * 254) / 360);
            const uint8_t sat = static_cast<uint8_t>(std::min<int32_t>(self->mArg & 0xFF, 254));
            MoveToHueSatTlv pl(hue, sat);
            err = esp_matter::client::interaction::invoke::send_request(seqCtx, &proxy, path, pl, okCb, errCb,
                                                                        chip::NullOptional);
        } else if (self->mCmdId == HAUS_CMD_SET_COVER_POS) {
            if (self->mArg < 0) {
                chip::app::CommandPathParams path{self->mEp, 0U, haus::matter::kClusterWindowCovering, kCmdCoverStop,
                                                  chip::app::CommandPathFlags::kEndpointIdValid};
                EmptyStructTlv pl{};
                err = esp_matter::client::interaction::invoke::send_request(seqCtx, &proxy, path, pl, okCb, errCb,
                                                                            chip::NullOptional);
            } else {
                chip::app::CommandPathParams path{self->mEp, 0U, haus::matter::kClusterWindowCovering,
                                                  kCmdCoverGoToLiftPct, chip::app::CommandPathFlags::kEndpointIdValid};
                const uint16_t closed100 =
                    static_cast<uint16_t>((100 - std::clamp<int32_t>(self->mArg, 0, 100)) * 100);
                CoverLiftPctTlv pl(closed100);
                err = esp_matter::client::interaction::invoke::send_request(seqCtx, &proxy, path, pl, okCb, errCb,
                                                                            chip::NullOptional);
            }
        }
        if (err != ESP_OK) finishInvokeFail(seq);
        chip::Platform::Delete(self);
    }

    static void onFail(void *ctx, const chip::ScopedNodeId &, CHIP_ERROR) {
        auto *self = static_cast<HausCmdOp *>(ctx);
        finishInvokeFail(self->mSeq);
        chip::Platform::Delete(self);
    }

    uint16_t mEp;
    uint16_t mCmdId;
    int32_t mArg;
    uint32_t mSeq;
    chip::Callback::Callback<chip::OnDeviceConnected> mOnConn;
    chip::Callback::Callback<chip::OnDeviceConnectionFailure> mOnFail;
};

class HausSubscribeOp final : public chip::app::ReadClient::Callback {
public:
    HausSubscribeOp(uint64_t nodeId, const haus_matter_ep_desc_t *eps, size_t epCount)
        : mNodeId(nodeId), mEpCount(std::min<size_t>(epCount, HAUS_MATTER_MAX_NODE_EPS)), mBuffered(*this),
          mOnConn(onConn, this), mOnFail(onFail, this) {
        for (size_t i = 0U; i < mEpCount; ++i) mEps[i] = eps[i];
    }

    void cancel() {
        mCancelled = true;
        mOnConn.Cancel();
        mOnFail.Cancel();
    }

    esp_err_t start() {
        auto *comm = esp_matter::controller::matter_controller_client::get_instance().get_commissioner();
        if (!comm || comm->GetConnectedDevice(mNodeId, &mOnConn, &mOnFail) != CHIP_NO_ERROR) {
            clearReservedSlot(this);
            emitHealth(false);
            chip::Platform::Delete(this);
            return ESP_FAIL;
        }
        return ESP_OK;
    }

    void OnSubscriptionEstablished(chip::SubscriptionId) override {
        if (mCancelled) return;
        for (auto &slot : g_matter.subs)
            if (slot.op == this) slot.healthy = true;
        emitHealth(true);
    }

    void OnAttributeData(const chip::app::ConcreteDataAttributePath &path, chip::TLV::TLVReader *data,
                         const chip::app::StatusIB &status) override {
        if (mCancelled || !status.IsSuccess() || !data) return;
        uint32_t capMask = haus::matter::kCapOnOff;
        for (size_t i = 0U; i < mEpCount; ++i)
            if (mEps[i].endpoint_id == path.mEndpointId) {
                capMask = mEps[i].cap_mask;
                break;
            }
        uint8_t prop = 0U;
        int32_t val = 0;
        if (!decodeMatterAttrToProp(path, *data, capMask, prop, val)) return;
        if (g_matter.eventCb != nullptr) {
            haus_matter_event_t ev{};
            ev.kind = HAUS_MATTER_EV_ATTR;
            ev.prop_id = prop;
            ev.endpoint_id = path.mEndpointId;
            ev.node_id = mNodeId;
            ev.value = val;
            ev.ts_ms = monoMsNow();
            g_matter.eventCb(g_matter.eventCtx, &ev);
        } else if (path.mClusterId == kClusterOnOff && path.mAttributeId == kAttrOnOff && g_matter.reportCb != nullptr) {
            g_matter.reportCb(g_matter.reportCtx, mNodeId, path.mEndpointId, val != 0);
        }
    }

    void OnDone(chip::app::ReadClient *client) override {
        clearSlotByClientOrOp(client, this);
        if (!mCancelled) emitHealth(false);
        if (client) chip::Platform::Delete(client);
        if (!mCancelled) chip::Platform::Delete(this);
    }

private:
    void emitHealth(bool healthy) const {
        if (g_matter.eventCb == nullptr) return;
        haus_matter_event_t ev{};
        ev.kind = HAUS_MATTER_EV_SUB_HEALTH;
        ev.node_id = mNodeId;
        ev.value = healthy ? 1 : 0;
        ev.ts_ms = monoMsNow();
        g_matter.eventCb(g_matter.eventCtx, &ev);
    }

    static void clearReservedSlot(HausSubscribeOp *self) {
        for (auto &slot : g_matter.subs)
            if (slot.op == self) slot = SubSlot{};
    }

    static void clearSlotByClientOrOp(chip::app::ReadClient *client, HausSubscribeOp *self) {
        for (auto &slot : g_matter.subs)
            if ((client != nullptr && slot.client == client) || (self != nullptr && slot.op == self)) slot = SubSlot{};
    }

    static void onConn(void *ctx, chip::Messaging::ExchangeManager &exMgr, const chip::SessionHandle &session) {
        auto *self = static_cast<HausSubscribeOp *>(ctx);
        if (self->mCancelled) {
            clearReservedSlot(self);
            chip::Platform::Delete(self);
            return;
        }
        // Capture operational peer IP in case the device changed IP on the LAN.
        if (g_matter.eventCb != nullptr && session->IsSecureSession()) {
            const auto &pa = session->AsSecureSession()->GetPeerAddress();
            haus_matter_event_t aev{};
            aev.kind = HAUS_MATTER_EV_PEER_ADDR;
            aev.node_id = self->mNodeId;
            aev.ts_ms = monoMsNow();
            chipIpToHausAddr(pa.GetIPAddress(), pa.GetPort(), pa.GetInterface(), aev.addr);
            if (aev.addr.family != HAUS_ADDR_NONE) g_matter.eventCb(g_matter.eventCtx, &aev);
        }
        SubSlot *targetSlot = nullptr;
        for (auto &slot : g_matter.subs)
            if (slot.op == self) {
                targetSlot = &slot;
                break;
            }
        if (!targetSlot) {
            self->emitHealth(false);
            chip::Platform::Delete(self);
            return;
        }
        chip::app::AttributePathParams paths[kMaxSubPaths];
        size_t pCount = 0U;
        bool allSensors = self->mEpCount > 0U;
        for (size_t i = 0U; i < self->mEpCount && pCount < kMaxSubPaths; ++i) {
            if (!haus::matter::isSensorOnly(self->mEps[i].cap_mask)) allSensors = false;
            pCount += buildAttrPathsForEp(self->mEps[i].endpoint_id, self->mEps[i].cap_mask, paths + pCount,
                                          kMaxSubPaths - pCount);
        }
        if (pCount == 0U) {
            paths[0] = chip::app::AttributePathParams(1U, kClusterOnOff, kAttrOnOff);
            pCount = 1U;
        }
        auto *client = chip::Platform::New<chip::app::ReadClient>(
            chip::app::InteractionModelEngine::GetInstance(), &exMgr, self->mBuffered,
            chip::app::ReadClient::InteractionType::Subscribe);
        if (!client) {
            *targetSlot = SubSlot{};
            self->emitHealth(false);
            chip::Platform::Delete(self);
            return;
        }
        chip::app::ReadPrepareParams params(session);
        params.mpAttributePathParamsList = paths;
        params.mAttributePathParamsListSize = pCount;
        params.mMinIntervalFloorSeconds = 1U;
        params.mMaxIntervalCeilingSeconds = allSensors ? 300U : 60U;
        params.mKeepSubscriptions = true;
        if (client->SendAutoResubscribeRequest(std::move(params)) != CHIP_NO_ERROR) {
            *targetSlot = SubSlot{};
            self->emitHealth(false);
            chip::Platform::Delete(client);
            chip::Platform::Delete(self);
            return;
        }
        *targetSlot = {self->mNodeId, false, false, client, self};
    }

    static void onFail(void *ctx, const chip::ScopedNodeId &, CHIP_ERROR) {
        auto *self = static_cast<HausSubscribeOp *>(ctx);
        clearReservedSlot(self);
        self->emitHealth(false);
        chip::Platform::Delete(self);
    }

    uint64_t mNodeId;
    size_t mEpCount = 0U;
    haus_matter_ep_desc_t mEps[HAUS_MATTER_MAX_NODE_EPS]{};
    bool mCancelled = false;
    chip::app::BufferedReadCallback mBuffered;
    chip::Callback::Callback<chip::OnDeviceConnected> mOnConn;
    chip::Callback::Callback<chip::OnDeviceConnectionFailure> mOnFail;
};

} // namespace haus::matter_adapter
