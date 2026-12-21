/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
#pragma once

/*
 * Compact stack-only Matter Interaction Model TLV command encoders and attribute decoders
 * for ESP-Matter controller operations (zero DataModelLogger bloat, WROOM-32 safe).
 */

#include "haus/matter/caps.hpp"
#include "haus/runtime/hub.h"

#include <algorithm>
#include <cstdint>

#include <app/AttributePathParams.h>
#include <app/ConcreteAttributePath.h>
#include <app/data-model/EncodableToTLV.h>
#include <lib/core/TLV.h>

namespace haus::matter_adapter {

inline constexpr uint32_t kClusterDescriptor = haus::matter::kClusterDescriptor;
inline constexpr uint32_t kAttrDeviceTypeList = 0x0000U;
inline constexpr uint32_t kAttrServerList = 0x0001U;
inline constexpr uint32_t kClusterOnOff = haus::matter::kClusterOnOff;
inline constexpr uint32_t kAttrOnOff = 0x0000U;
inline constexpr uint32_t kCmdOff = 0x0000U;
inline constexpr uint32_t kCmdOn = 0x0001U;

inline constexpr uint32_t kAttrCurrentLevel = 0x0000U;
inline constexpr uint32_t kCmdMoveToLevelWithOnOff = 0x0004U;
inline constexpr uint32_t kAttrColorHue = 0x0000U;
inline constexpr uint32_t kAttrColorSat = 0x0001U;
inline constexpr uint32_t kAttrColorTempMireds = 0x0007U;
inline constexpr uint32_t kCmdMoveToHueAndSat = 0x0006U;
inline constexpr uint32_t kCmdMoveToColorTemp = 0x000AU;
inline constexpr uint32_t kAttrActivePower = 0x0008U;
inline constexpr uint32_t kAttrMeasuredValue = 0x0000U;
inline constexpr uint32_t kAttrOccupancy = 0x0000U;
inline constexpr uint32_t kAttrBooleanState = 0x0000U;
inline constexpr uint32_t kAttrCoverLiftPct100 = 0x000EU;
inline constexpr uint32_t kCmdCoverUpOpen = 0x0000U;
inline constexpr uint32_t kCmdCoverDownClose = 0x0001U;
inline constexpr uint32_t kCmdCoverStop = 0x0002U;
inline constexpr uint32_t kCmdCoverGoToLiftPct = 0x0005U;
inline constexpr uint32_t kAttrThermLocalTemp = 0x0000U;
inline constexpr uint32_t kAttrThermHeatSetpoint = 0x0012U;
inline constexpr uint32_t kAttrThermSysMode = 0x001CU;
inline constexpr uint32_t kAttrFanMode = 0x0000U;
inline constexpr uint32_t kAttrFanPercentSetting = 0x0002U;
inline constexpr uint32_t kAttrFanPercentCurrent = 0x0003U;

class EmptyStructTlv final : public chip::app::DataModel::EncodableToTLV {
public:
    CHIP_ERROR EncodeTo(chip::TLV::TLVWriter &writer, chip::TLV::Tag tag) const override {
        chip::TLV::TLVType outer{};
        ReturnErrorOnFailure(writer.StartContainer(tag, chip::TLV::kTLVType_Structure, outer));
        return writer.EndContainer(outer);
    }
};

class MoveToLevelTlv final : public chip::app::DataModel::EncodableToTLV {
public:
    explicit MoveToLevelTlv(uint8_t level) : mLevel(level) {}
    CHIP_ERROR EncodeTo(chip::TLV::TLVWriter &writer, chip::TLV::Tag tag) const override {
        chip::TLV::TLVType outer{};
        ReturnErrorOnFailure(writer.StartContainer(tag, chip::TLV::kTLVType_Structure, outer));
        ReturnErrorOnFailure(writer.Put(chip::TLV::ContextTag(0U), mLevel));
        ReturnErrorOnFailure(writer.PutNull(chip::TLV::ContextTag(1U))); // transitionTime = null
        ReturnErrorOnFailure(writer.Put(chip::TLV::ContextTag(2U), static_cast<uint8_t>(0U)));
        ReturnErrorOnFailure(writer.Put(chip::TLV::ContextTag(3U), static_cast<uint8_t>(0U)));
        return writer.EndContainer(outer);
    }

private:
    uint8_t mLevel;
};

class MoveToColorTempTlv final : public chip::app::DataModel::EncodableToTLV {
public:
    explicit MoveToColorTempTlv(uint16_t mireds) : mMireds(mireds) {}
    CHIP_ERROR EncodeTo(chip::TLV::TLVWriter &writer, chip::TLV::Tag tag) const override {
        chip::TLV::TLVType outer{};
        ReturnErrorOnFailure(writer.StartContainer(tag, chip::TLV::kTLVType_Structure, outer));
        ReturnErrorOnFailure(writer.Put(chip::TLV::ContextTag(0U), mMireds));
        ReturnErrorOnFailure(writer.Put(chip::TLV::ContextTag(1U), static_cast<uint16_t>(0U)));
        ReturnErrorOnFailure(writer.Put(chip::TLV::ContextTag(2U), static_cast<uint8_t>(0U)));
        ReturnErrorOnFailure(writer.Put(chip::TLV::ContextTag(3U), static_cast<uint8_t>(0U)));
        return writer.EndContainer(outer);
    }

private:
    uint16_t mMireds;
};

class MoveToHueSatTlv final : public chip::app::DataModel::EncodableToTLV {
public:
    MoveToHueSatTlv(uint8_t hue, uint8_t sat) : mHue(hue), mSat(sat) {}
    CHIP_ERROR EncodeTo(chip::TLV::TLVWriter &writer, chip::TLV::Tag tag) const override {
        chip::TLV::TLVType outer{};
        ReturnErrorOnFailure(writer.StartContainer(tag, chip::TLV::kTLVType_Structure, outer));
        ReturnErrorOnFailure(writer.Put(chip::TLV::ContextTag(0U), mHue));
        ReturnErrorOnFailure(writer.Put(chip::TLV::ContextTag(1U), mSat));
        ReturnErrorOnFailure(writer.Put(chip::TLV::ContextTag(2U), static_cast<uint16_t>(0U)));
        ReturnErrorOnFailure(writer.Put(chip::TLV::ContextTag(3U), static_cast<uint8_t>(0U)));
        ReturnErrorOnFailure(writer.Put(chip::TLV::ContextTag(4U), static_cast<uint8_t>(0U)));
        return writer.EndContainer(outer);
    }

private:
    uint8_t mHue, mSat;
};

class CoverLiftPctTlv final : public chip::app::DataModel::EncodableToTLV {
public:
    explicit CoverLiftPctTlv(uint16_t pct100ths) : mPct(pct100ths) {}
    CHIP_ERROR EncodeTo(chip::TLV::TLVWriter &writer, chip::TLV::Tag tag) const override {
        chip::TLV::TLVType outer{};
        ReturnErrorOnFailure(writer.StartContainer(tag, chip::TLV::kTLVType_Structure, outer));
        ReturnErrorOnFailure(writer.Put(chip::TLV::ContextTag(0U), mPct));
        return writer.EndContainer(outer);
    }

private:
    uint16_t mPct;
};

inline size_t buildAttrPathsForEp(uint16_t ep, uint32_t capMask, chip::app::AttributePathParams *out, size_t maxOut) {
    const uint32_t m = capMask != 0U ? capMask : haus::matter::kCapOnOff;
    size_t n = 0U;
    const auto add = [&](uint32_t cid, uint32_t aid) {
        if (n < maxOut) out[n++] = chip::app::AttributePathParams(ep, cid, aid);
    };
    if (m & haus::matter::kCapOnOff) add(haus::matter::kClusterOnOff, kAttrOnOff);
    if (m & haus::matter::kCapLevel) add(haus::matter::kClusterLevelControl, kAttrCurrentLevel);
    if (m & haus::matter::kCapColorTemp) add(haus::matter::kClusterColorControl, kAttrColorTempMireds);
    if (m & haus::matter::kCapColorHsv) {
        add(haus::matter::kClusterColorControl, kAttrColorHue);
        add(haus::matter::kClusterColorControl, kAttrColorSat);
    }
    if (m & haus::matter::kCapPowerW) add(haus::matter::kClusterElectricalPower, kAttrActivePower);
    if (m & haus::matter::kCapTemp) add(haus::matter::kClusterTemperature, kAttrMeasuredValue);
    if (m & haus::matter::kCapHumidity) add(haus::matter::kClusterHumidity, kAttrMeasuredValue);
    if (m & haus::matter::kCapOccupancy) add(haus::matter::kClusterOccupancy, kAttrOccupancy);
    if (m & haus::matter::kCapContact) add(haus::matter::kClusterBooleanState, kAttrBooleanState);
    if (m & haus::matter::kCapIlluminance) add(haus::matter::kClusterIlluminance, kAttrMeasuredValue);
    if (m & haus::matter::kCapCover) add(haus::matter::kClusterWindowCovering, kAttrCoverLiftPct100);
    if (m & haus::matter::kCapThermostat) {
        add(haus::matter::kClusterThermostat, kAttrThermLocalTemp);
        add(haus::matter::kClusterThermostat, kAttrThermHeatSetpoint);
        add(haus::matter::kClusterThermostat, kAttrThermSysMode);
    }
    if (m & haus::matter::kCapFan) {
        add(haus::matter::kClusterFanControl, kAttrFanMode);
        add(haus::matter::kClusterFanControl, kAttrFanPercentCurrent);
    }
    return n;
}

inline bool decodeMatterAttrToProp(const chip::app::ConcreteDataAttributePath &path, chip::TLV::TLVReader &data,
                                   uint32_t capMask, uint8_t &outProp, int32_t &outVal) {
    const uint32_t m = capMask != 0U ? capMask : haus::matter::kCapOnOff;
    if (path.mClusterId == haus::matter::kClusterOnOff && path.mAttributeId == kAttrOnOff) {
        bool v = false;
        if (data.Get(v) != CHIP_NO_ERROR) return false;
        outProp = haus::matter::propSlotForCap(m, haus::matter::kCapOnOff);
        outVal = v ? 1 : 0;
        return true;
    }
    if (path.mClusterId == haus::matter::kClusterLevelControl && path.mAttributeId == kAttrCurrentLevel) {
        uint8_t v = 0U;
        if (data.GetType() == chip::TLV::kTLVType_Null || data.Get(v) != CHIP_NO_ERROR) return false;
        outProp = haus::matter::propSlotForCap(m, haus::matter::kCapLevel);
        outVal = v >= 254U ? 255 : static_cast<int32_t>(v);
        return true;
    }
    if (path.mClusterId == haus::matter::kClusterColorControl && path.mAttributeId == kAttrColorTempMireds) {
        uint16_t mireds = 0U;
        if (data.Get(mireds) != CHIP_NO_ERROR || mireds == 0U) return false;
        outProp = haus::matter::propSlotForCap(m, haus::matter::kCapColorTemp);
        outVal = static_cast<int32_t>(1000000U / mireds);
        return true;
    }
    if (path.mClusterId == haus::matter::kClusterColorControl && path.mAttributeId == kAttrColorHue) {
        uint8_t hue = 0U;
        if (data.Get(hue) != CHIP_NO_ERROR) return false;
        outProp = haus::matter::propSlotForCap(m, haus::matter::kCapColorHsv);
        const int32_t hueDeg = static_cast<int32_t>((static_cast<uint32_t>(hue) * 360U + 127U) / 254U);
        outVal = haus::matter::kColorHsvPatchHue | ((hueDeg > 360 ? 360 : hueDeg) << 8);
        return true;
    }
    if (path.mClusterId == haus::matter::kClusterColorControl && path.mAttributeId == kAttrColorSat) {
        uint8_t sat = 0U;
        if (data.Get(sat) != CHIP_NO_ERROR) return false;
        outProp = haus::matter::propSlotForCap(m, haus::matter::kCapColorHsv);
        const int32_t satPct = static_cast<int32_t>((static_cast<uint32_t>(sat) * 100U + 127U) / 254U);
        outVal = haus::matter::kColorHsvPatchSat | (satPct > 100 ? 100 : satPct);
        return true;
    }
    if (path.mClusterId == haus::matter::kClusterElectricalPower && path.mAttributeId == kAttrActivePower) {
        int64_t mw = 0;
        if (data.GetType() == chip::TLV::kTLVType_Null || data.Get(mw) != CHIP_NO_ERROR) return false;
        outProp = haus::matter::propSlotForCap(m, haus::matter::kCapPowerW);
        const int64_t w = mw / 1000;
        outVal = static_cast<int32_t>(std::clamp<int64_t>(w, INT32_MIN, INT32_MAX));
        return true;
    }
    if (path.mClusterId == haus::matter::kClusterTemperature && path.mAttributeId == kAttrMeasuredValue) {
        int16_t v = 0;
        if (data.GetType() == chip::TLV::kTLVType_Null || data.Get(v) != CHIP_NO_ERROR) return false;
        outProp = haus::matter::propSlotForCap(m, haus::matter::kCapTemp);
        outVal = static_cast<int32_t>(v);
        return true;
    }
    if (path.mClusterId == haus::matter::kClusterHumidity && path.mAttributeId == kAttrMeasuredValue) {
        uint16_t v = 0U;
        if (data.GetType() == chip::TLV::kTLVType_Null || data.Get(v) != CHIP_NO_ERROR) return false;
        outProp = haus::matter::propSlotForCap(m, haus::matter::kCapHumidity);
        outVal = static_cast<int32_t>(v);
        return true;
    }
    if (path.mClusterId == haus::matter::kClusterOccupancy && path.mAttributeId == kAttrOccupancy) {
        uint8_t bmp = 0U;
        if (data.Get(bmp) != CHIP_NO_ERROR) return false;
        outProp = haus::matter::propSlotForCap(m, haus::matter::kCapOccupancy);
        outVal = (bmp & 1U) != 0U ? 1 : 0;
        return true;
    }
    if (path.mClusterId == haus::matter::kClusterBooleanState && path.mAttributeId == kAttrBooleanState) {
        bool v = false;
        if (data.Get(v) != CHIP_NO_ERROR) return false;
        outProp = haus::matter::propSlotForCap(m, haus::matter::kCapContact);
        outVal = v ? 1 : 0;
        return true;
    }
    if (path.mClusterId == haus::matter::kClusterIlluminance && path.mAttributeId == kAttrMeasuredValue) {
        uint16_t v = 0U;
        if (data.GetType() == chip::TLV::kTLVType_Null || data.Get(v) != CHIP_NO_ERROR) return false;
        outProp = haus::matter::propSlotForCap(m, haus::matter::kCapIlluminance);
        return haus::matter::illuminanceMeasuredToLux(v, outVal);
    }
    if (path.mClusterId == haus::matter::kClusterWindowCovering && path.mAttributeId == kAttrCoverLiftPct100) {
        uint16_t pct100 = 0U;
        if (data.GetType() == chip::TLV::kTLVType_Null || data.Get(pct100) != CHIP_NO_ERROR) return false;
        outProp = haus::matter::propSlotForCap(m, haus::matter::kCapCover);
        const int32_t closedPct = static_cast<int32_t>(std::min<uint16_t>(pct100, 10000U) / 100U);
        outVal = 100 - closedPct; // Matter 0=open, 10000=closed -> Haus 100=open, 0=closed
        return true;
    }
    if (path.mClusterId == haus::matter::kClusterThermostat) {
        if (path.mAttributeId == kAttrThermLocalTemp) {
            int16_t v = 0;
            if (data.GetType() == chip::TLV::kTLVType_Null || data.Get(v) != CHIP_NO_ERROR) return false;
            outProp = 0U;
            outVal = v;
            return true;
        }
        if (path.mAttributeId == kAttrThermHeatSetpoint) {
            int16_t v = 0;
            if (data.Get(v) != CHIP_NO_ERROR) return false;
            outProp = 1U;
            outVal = v;
            return true;
        }
        if (path.mAttributeId == kAttrThermSysMode) {
            uint8_t v = 0U;
            if (data.Get(v) != CHIP_NO_ERROR) return false;
            outProp = 2U;
            outVal = v;
            return true;
        }
    }
    if (path.mClusterId == haus::matter::kClusterFanControl) {
        if (path.mAttributeId == kAttrFanMode) {
            uint8_t v = 0U;
            if (data.Get(v) != CHIP_NO_ERROR) return false;
            outProp = 0U;
            outVal = v;
            return true;
        }
        if (path.mAttributeId == kAttrFanPercentCurrent || path.mAttributeId == kAttrFanPercentSetting) {
            uint8_t v = 0U;
            if (data.GetType() == chip::TLV::kTLVType_Null || data.Get(v) != CHIP_NO_ERROR) return false;
            outProp = 1U;
            outVal = std::min<int32_t>(v, 100);
            return true;
        }
    }
    return false;
}

} // namespace haus::matter_adapter
