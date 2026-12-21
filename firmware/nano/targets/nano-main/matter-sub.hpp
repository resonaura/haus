/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
#pragma once

/*
 * Per-node multi-path Matter subscription operation for ESP-Matter controller adapter.
 * Separated from matter-ops.hpp to keep every authored file within the 500-line ceiling.
 */

#include "matter-ops.hpp"

namespace haus::matter_adapter {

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
