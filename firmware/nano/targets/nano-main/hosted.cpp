/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * The messages ESP-Hosted exchanges with the network coprocessor of an ESP32-P4. Its generated
 * table names all 270 of them, and with it the image held descriptions of messages for features
 * that are switched off: enterprise Wi-Fi, DPP, GPIO, radio tests and others. This table has the
 * messages that the enabled features compose or read. targets/hosted.cmake puts the functions
 * below in place of the generated ones; the bytes on the wire stay the same.
 *
 * A message outside the table was read and then dropped by ESP-Hosted; protobuf-c now keeps it as
 * an unknown field until it is dropped in the same place.
 */

#include <array>
#include <cstddef>
#include <type_traits>

#include "gen_v2.h"
#include "sdkconfig.h"

#if defined(CONFIG_ESP_HOSTED_HOST_FEAT_BT_READY) || defined(CONFIG_ESP_HOSTED_HOST_FEAT_FEATURE_CONTROL_READY) ||     \
    defined(CONFIG_ESP_HOSTED_HOST_FEAT_HEARTBEAT_READY) || defined(CONFIG_ESP_HOSTED_HOST_FEAT_MEM_MONITOR_READY) ||  \
    defined(CONFIG_ESP_HOSTED_HOST_FEAT_WIFI_EXT_ITWT_READY) ||                                                        \
    defined(CONFIG_ESP_HOSTED_HOST_FEAT_WIFI_EXT_DPP_READY) ||                                                         \
    defined(CONFIG_ESP_HOSTED_HOST_FEAT_WIFI_EXT_ENT_READY) || defined(CONFIG_ESP_HOSTED_HOST_FEAT_GPIO_EXP_READY) ||  \
    defined(CONFIG_ESP_HOSTED_HOST_FEAT_RF_CERT_READY) || defined(CONFIG_ESP_HOSTED_HOST_FEAT_CP_EXT_COEX_READY) ||    \
    defined(CONFIG_ESP_HOSTED_HOST_FEAT_NW_SPLIT_READY)
#error "add the messages of the enabled ESP-Hosted feature to this table"
#endif

namespace {

/* Every response that only reports a result has this layout, so one description serves them all. */
using Result = RpcRespWifiStart;

template <typename Message> constexpr bool plainResult() {
    if constexpr (requires(Message message) { message.resp; }) {
        /* Nothing before or after the result, not even padding that could hide another field. */
        return offsetof(Message, resp) == sizeof(ProtobufCMessage) &&
               sizeof(Message) == sizeof(ProtobufCMessage) + sizeof(Message::resp) &&
               std::is_same_v<decltype(Message::resp), decltype(Result::resp)>;
    }
    return false;
}
#ifdef CONFIG_IDF_TARGET
static_assert(plainResult<Result>() && !plainResult<RpcRespWifiGetConfig>());
#endif

constexpr ProtobufCFieldDescriptor scalar(unsigned id, ProtobufCType type, std::size_t offset) {
    return {nullptr, id, PROTOBUF_C_LABEL_NONE, type, 0, static_cast<unsigned>(offset), nullptr, nullptr, 0, 0,
            nullptr, nullptr};
}

template <typename Message>
constexpr ProtobufCFieldDescriptor message(unsigned id, std::size_t offset,
                                           const ProtobufCMessageDescriptor &descriptor) {
    return {nullptr,
            id,
            PROTOBUF_C_LABEL_NONE,
            PROTOBUF_C_TYPE_MESSAGE,
            offsetof(Rpc, payload_case),
            static_cast<unsigned>(offset),
            plainResult<Message>() ? &rpc__resp__wifi_start__descriptor : &descriptor,
            nullptr,
            PROTOBUF_C_FIELD_FLAG_ONEOF,
            0,
            nullptr,
            nullptr};
}

#define MESSAGE(id, member, name)                                                                                      \
    message<std::remove_pointer_t<decltype(Rpc::member)>>(RPC__PAYLOAD_##id, offsetof(Rpc, member), name##__descriptor)

/* In the order of their numbers, as protobuf-c requires. */
constexpr std::array fields{
    scalar(1, PROTOBUF_C_TYPE_ENUM, offsetof(Rpc, msg_type)),
    scalar(2, PROTOBUF_C_TYPE_ENUM, offsetof(Rpc, msg_id)),
    scalar(3, PROTOBUF_C_TYPE_UINT32, offsetof(Rpc, uid)),
    MESSAGE(REQ_GET_MAC_ADDRESS, req_get_mac_address, rpc__req__get_mac_address),
    MESSAGE(REQ_SET_MAC_ADDRESS, req_set_mac_address, rpc__req__set_mac_address),
    MESSAGE(REQ_GET_WIFI_MODE, req_get_wifi_mode, rpc__req__get_mode),
    MESSAGE(REQ_SET_WIFI_MODE, req_set_wifi_mode, rpc__req__set_mode),
    MESSAGE(REQ_OTA_ACTIVATE, req_ota_activate, rpc__req__otaactivate),
    MESSAGE(REQ_WIFI_SCAN_PARAMS, req_wifi_scan_params, rpc__req__wifi_scan_params),
    MESSAGE(REQ_WIFI_SET_PS, req_wifi_set_ps, rpc__req__set_ps),
    MESSAGE(REQ_WIFI_GET_PS, req_wifi_get_ps, rpc__req__get_ps),
    MESSAGE(REQ_OTA_BEGIN, req_ota_begin, rpc__req__otabegin),
    MESSAGE(REQ_OTA_WRITE, req_ota_write, rpc__req__otawrite),
    MESSAGE(REQ_OTA_END, req_ota_end, rpc__req__otaend),
    MESSAGE(REQ_SET_WIFI_MAX_TX_POWER, req_set_wifi_max_tx_power, rpc__req__wifi_set_max_tx_power),
    MESSAGE(REQ_GET_WIFI_MAX_TX_POWER, req_get_wifi_max_tx_power, rpc__req__wifi_get_max_tx_power),
    MESSAGE(REQ_WIFI_INIT, req_wifi_init, rpc__req__wifi_init),
    MESSAGE(REQ_WIFI_DEINIT, req_wifi_deinit, rpc__req__wifi_deinit),
    MESSAGE(REQ_WIFI_START, req_wifi_start, rpc__req__wifi_start),
    MESSAGE(REQ_WIFI_STOP, req_wifi_stop, rpc__req__wifi_stop),
    MESSAGE(REQ_WIFI_CONNECT, req_wifi_connect, rpc__req__wifi_connect),
    MESSAGE(REQ_WIFI_DISCONNECT, req_wifi_disconnect, rpc__req__wifi_disconnect),
    MESSAGE(REQ_WIFI_SET_CONFIG, req_wifi_set_config, rpc__req__wifi_set_config),
    MESSAGE(REQ_WIFI_GET_CONFIG, req_wifi_get_config, rpc__req__wifi_get_config),
    MESSAGE(REQ_WIFI_SCAN_START, req_wifi_scan_start, rpc__req__wifi_scan_start),
    MESSAGE(REQ_WIFI_SCAN_STOP, req_wifi_scan_stop, rpc__req__wifi_scan_stop),
    MESSAGE(REQ_WIFI_SCAN_GET_AP_NUM, req_wifi_scan_get_ap_num, rpc__req__wifi_scan_get_ap_num),
    MESSAGE(REQ_WIFI_SCAN_GET_AP_RECORDS, req_wifi_scan_get_ap_records, rpc__req__wifi_scan_get_ap_records),
    MESSAGE(REQ_WIFI_CLEAR_AP_LIST, req_wifi_clear_ap_list, rpc__req__wifi_clear_ap_list),
    MESSAGE(REQ_WIFI_RESTORE, req_wifi_restore, rpc__req__wifi_restore),
    MESSAGE(REQ_WIFI_CLEAR_FAST_CONNECT, req_wifi_clear_fast_connect, rpc__req__wifi_clear_fast_connect),
    MESSAGE(REQ_WIFI_DEAUTH_STA, req_wifi_deauth_sta, rpc__req__wifi_deauth_sta),
    MESSAGE(REQ_WIFI_STA_GET_AP_INFO, req_wifi_sta_get_ap_info, rpc__req__wifi_sta_get_ap_info),
    MESSAGE(REQ_WIFI_SET_PROTOCOL, req_wifi_set_protocol, rpc__req__wifi_set_protocol),
    MESSAGE(REQ_WIFI_GET_PROTOCOL, req_wifi_get_protocol, rpc__req__wifi_get_protocol),
    MESSAGE(REQ_WIFI_SET_BANDWIDTH, req_wifi_set_bandwidth, rpc__req__wifi_set_bandwidth),
    MESSAGE(REQ_WIFI_GET_BANDWIDTH, req_wifi_get_bandwidth, rpc__req__wifi_get_bandwidth),
    MESSAGE(REQ_WIFI_SET_CHANNEL, req_wifi_set_channel, rpc__req__wifi_set_channel),
    MESSAGE(REQ_WIFI_GET_CHANNEL, req_wifi_get_channel, rpc__req__wifi_get_channel),
    MESSAGE(REQ_WIFI_SET_COUNTRY, req_wifi_set_country, rpc__req__wifi_set_country),
    MESSAGE(REQ_WIFI_GET_COUNTRY, req_wifi_get_country, rpc__req__wifi_get_country),
    MESSAGE(REQ_WIFI_AP_GET_STA_LIST, req_wifi_ap_get_sta_list, rpc__req__wifi_ap_get_sta_list),
    MESSAGE(REQ_WIFI_AP_GET_STA_AID, req_wifi_ap_get_sta_aid, rpc__req__wifi_ap_get_sta_aid),
    MESSAGE(REQ_WIFI_SET_STORAGE, req_wifi_set_storage, rpc__req__wifi_set_storage),
    MESSAGE(REQ_WIFI_SET_INACTIVE_TIME, req_wifi_set_inactive_time, rpc__req__wifi_set_inactive_time),
    MESSAGE(REQ_WIFI_GET_INACTIVE_TIME, req_wifi_get_inactive_time, rpc__req__wifi_get_inactive_time),
    MESSAGE(REQ_WIFI_SET_COUNTRY_CODE, req_wifi_set_country_code, rpc__req__wifi_set_country_code),
    MESSAGE(REQ_WIFI_GET_COUNTRY_CODE, req_wifi_get_country_code, rpc__req__wifi_get_country_code),
    MESSAGE(REQ_WIFI_DISABLE_PMF_CONFIG, req_wifi_disable_pmf_config, rpc__req__wifi_disable_pmf_config),
    MESSAGE(REQ_WIFI_STA_GET_AID, req_wifi_sta_get_aid, rpc__req__wifi_sta_get_aid),
    MESSAGE(REQ_WIFI_STA_GET_NEGOTIATED_PHYMODE, req_wifi_sta_get_negotiated_phymode, rpc__req__wifi_sta_get_negotiated_phymode),
    MESSAGE(REQ_WIFI_STA_GET_RSSI, req_wifi_sta_get_rssi, rpc__req__wifi_sta_get_rssi),
    MESSAGE(REQ_WIFI_SET_PROTOCOLS, req_wifi_set_protocols, rpc__req__wifi_set_protocols),
    MESSAGE(REQ_WIFI_GET_PROTOCOLS, req_wifi_get_protocols, rpc__req__wifi_get_protocols),
    MESSAGE(REQ_WIFI_SET_BANDWIDTHS, req_wifi_set_bandwidths, rpc__req__wifi_set_bandwidths),
    MESSAGE(REQ_WIFI_GET_BANDWIDTHS, req_wifi_get_bandwidths, rpc__req__wifi_get_bandwidths),
    MESSAGE(REQ_WIFI_SET_BAND, req_wifi_set_band, rpc__req__wifi_set_band),
    MESSAGE(REQ_WIFI_GET_BAND, req_wifi_get_band, rpc__req__wifi_get_band),
    MESSAGE(REQ_WIFI_SET_BANDMODE, req_wifi_set_bandmode, rpc__req__wifi_set_band_mode),
    MESSAGE(REQ_WIFI_GET_BANDMODE, req_wifi_get_bandmode, rpc__req__wifi_get_band_mode),
    MESSAGE(REQ_GET_COPROCESSOR_FWVERSION, req_get_coprocessor_fwversion, rpc__req__get_coprocessor_fw_version),
    MESSAGE(REQ_WIFI_SCAN_GET_AP_RECORD, req_wifi_scan_get_ap_record, rpc__req__wifi_scan_get_ap_record),
    MESSAGE(REQ_WIFI_STA_TWT_CONFIG, req_wifi_sta_twt_config, rpc__req__wifi_sta_twt_config),
    MESSAGE(REQ_WIFI_SET_OKC_SUPPORT, req_wifi_set_okc_support, rpc__req__wifi_set_okc_support),
    MESSAGE(REQ_IFACE_MAC_ADDR_SET_GET, req_iface_mac_addr_set_get, rpc__req__iface_mac_addr_set_get),
    MESSAGE(REQ_CUSTOM_RPC, req_custom_rpc, rpc__req__custom_rpc),
    MESSAGE(REQ_SET_CONTEXT, req_set_context, rpc__req__set_context),
    MESSAGE(RESP_GET_MAC_ADDRESS, resp_get_mac_address, rpc__resp__get_mac_address),
    MESSAGE(RESP_SET_MAC_ADDRESS, resp_set_mac_address, rpc__resp__set_mac_address),
    MESSAGE(RESP_GET_WIFI_MODE, resp_get_wifi_mode, rpc__resp__get_mode),
    MESSAGE(RESP_SET_WIFI_MODE, resp_set_wifi_mode, rpc__resp__set_mode),
    MESSAGE(RESP_OTA_ACTIVATE, resp_ota_activate, rpc__resp__otaactivate),
    MESSAGE(RESP_WIFI_SCAN_PARAMS, resp_wifi_scan_params, rpc__resp__wifi_scan_params),
    MESSAGE(RESP_WIFI_SET_PS, resp_wifi_set_ps, rpc__resp__set_ps),
    MESSAGE(RESP_WIFI_GET_PS, resp_wifi_get_ps, rpc__resp__get_ps),
    MESSAGE(RESP_OTA_BEGIN, resp_ota_begin, rpc__resp__otabegin),
    MESSAGE(RESP_OTA_WRITE, resp_ota_write, rpc__resp__otawrite),
    MESSAGE(RESP_OTA_END, resp_ota_end, rpc__resp__otaend),
    MESSAGE(RESP_SET_WIFI_MAX_TX_POWER, resp_set_wifi_max_tx_power, rpc__resp__wifi_set_max_tx_power),
    MESSAGE(RESP_GET_WIFI_MAX_TX_POWER, resp_get_wifi_max_tx_power, rpc__resp__wifi_get_max_tx_power),
    MESSAGE(RESP_WIFI_INIT, resp_wifi_init, rpc__resp__wifi_init),
    MESSAGE(RESP_WIFI_DEINIT, resp_wifi_deinit, rpc__resp__wifi_deinit),
    MESSAGE(RESP_WIFI_START, resp_wifi_start, rpc__resp__wifi_start),
    MESSAGE(RESP_WIFI_STOP, resp_wifi_stop, rpc__resp__wifi_stop),
    MESSAGE(RESP_WIFI_CONNECT, resp_wifi_connect, rpc__resp__wifi_connect),
    MESSAGE(RESP_WIFI_DISCONNECT, resp_wifi_disconnect, rpc__resp__wifi_disconnect),
    MESSAGE(RESP_WIFI_SET_CONFIG, resp_wifi_set_config, rpc__resp__wifi_set_config),
    MESSAGE(RESP_WIFI_GET_CONFIG, resp_wifi_get_config, rpc__resp__wifi_get_config),
    MESSAGE(RESP_WIFI_SCAN_START, resp_wifi_scan_start, rpc__resp__wifi_scan_start),
    MESSAGE(RESP_WIFI_SCAN_STOP, resp_wifi_scan_stop, rpc__resp__wifi_scan_stop),
    MESSAGE(RESP_WIFI_SCAN_GET_AP_NUM, resp_wifi_scan_get_ap_num, rpc__resp__wifi_scan_get_ap_num),
    MESSAGE(RESP_WIFI_SCAN_GET_AP_RECORDS, resp_wifi_scan_get_ap_records, rpc__resp__wifi_scan_get_ap_records),
    MESSAGE(RESP_WIFI_CLEAR_AP_LIST, resp_wifi_clear_ap_list, rpc__resp__wifi_clear_ap_list),
    MESSAGE(RESP_WIFI_RESTORE, resp_wifi_restore, rpc__resp__wifi_restore),
    MESSAGE(RESP_WIFI_CLEAR_FAST_CONNECT, resp_wifi_clear_fast_connect, rpc__resp__wifi_clear_fast_connect),
    MESSAGE(RESP_WIFI_DEAUTH_STA, resp_wifi_deauth_sta, rpc__resp__wifi_deauth_sta),
    MESSAGE(RESP_WIFI_STA_GET_AP_INFO, resp_wifi_sta_get_ap_info, rpc__resp__wifi_sta_get_ap_info),
    MESSAGE(RESP_WIFI_SET_PROTOCOL, resp_wifi_set_protocol, rpc__resp__wifi_set_protocol),
    MESSAGE(RESP_WIFI_GET_PROTOCOL, resp_wifi_get_protocol, rpc__resp__wifi_get_protocol),
    MESSAGE(RESP_WIFI_SET_BANDWIDTH, resp_wifi_set_bandwidth, rpc__resp__wifi_set_bandwidth),
    MESSAGE(RESP_WIFI_GET_BANDWIDTH, resp_wifi_get_bandwidth, rpc__resp__wifi_get_bandwidth),
    MESSAGE(RESP_WIFI_SET_CHANNEL, resp_wifi_set_channel, rpc__resp__wifi_set_channel),
    MESSAGE(RESP_WIFI_GET_CHANNEL, resp_wifi_get_channel, rpc__resp__wifi_get_channel),
    MESSAGE(RESP_WIFI_SET_COUNTRY, resp_wifi_set_country, rpc__resp__wifi_set_country),
    MESSAGE(RESP_WIFI_GET_COUNTRY, resp_wifi_get_country, rpc__resp__wifi_get_country),
    MESSAGE(RESP_WIFI_AP_GET_STA_LIST, resp_wifi_ap_get_sta_list, rpc__resp__wifi_ap_get_sta_list),
    MESSAGE(RESP_WIFI_AP_GET_STA_AID, resp_wifi_ap_get_sta_aid, rpc__resp__wifi_ap_get_sta_aid),
    MESSAGE(RESP_WIFI_SET_STORAGE, resp_wifi_set_storage, rpc__resp__wifi_set_storage),
    MESSAGE(RESP_WIFI_SET_INACTIVE_TIME, resp_wifi_set_inactive_time, rpc__resp__wifi_set_inactive_time),
    MESSAGE(RESP_WIFI_GET_INACTIVE_TIME, resp_wifi_get_inactive_time, rpc__resp__wifi_get_inactive_time),
    MESSAGE(RESP_WIFI_SET_COUNTRY_CODE, resp_wifi_set_country_code, rpc__resp__wifi_set_country_code),
    MESSAGE(RESP_WIFI_GET_COUNTRY_CODE, resp_wifi_get_country_code, rpc__resp__wifi_get_country_code),
    MESSAGE(RESP_WIFI_DISABLE_PMF_CONFIG, resp_wifi_disable_pmf_config, rpc__resp__wifi_disable_pmf_config),
    MESSAGE(RESP_WIFI_STA_GET_AID, resp_wifi_sta_get_aid, rpc__resp__wifi_sta_get_aid),
    MESSAGE(RESP_WIFI_STA_GET_NEGOTIATED_PHYMODE, resp_wifi_sta_get_negotiated_phymode, rpc__resp__wifi_sta_get_negotiated_phymode),
    MESSAGE(RESP_WIFI_STA_GET_RSSI, resp_wifi_sta_get_rssi, rpc__resp__wifi_sta_get_rssi),
    MESSAGE(RESP_WIFI_SET_PROTOCOLS, resp_wifi_set_protocols, rpc__resp__wifi_set_protocols),
    MESSAGE(RESP_WIFI_GET_PROTOCOLS, resp_wifi_get_protocols, rpc__resp__wifi_get_protocols),
    MESSAGE(RESP_WIFI_SET_BANDWIDTHS, resp_wifi_set_bandwidths, rpc__resp__wifi_set_bandwidths),
    MESSAGE(RESP_WIFI_GET_BANDWIDTHS, resp_wifi_get_bandwidths, rpc__resp__wifi_get_bandwidths),
    MESSAGE(RESP_WIFI_SET_BAND, resp_wifi_set_band, rpc__resp__wifi_set_band),
    MESSAGE(RESP_WIFI_GET_BAND, resp_wifi_get_band, rpc__resp__wifi_get_band),
    MESSAGE(RESP_WIFI_SET_BANDMODE, resp_wifi_set_bandmode, rpc__resp__wifi_set_band_mode),
    MESSAGE(RESP_WIFI_GET_BANDMODE, resp_wifi_get_bandmode, rpc__resp__wifi_get_band_mode),
    MESSAGE(RESP_GET_COPROCESSOR_FWVERSION, resp_get_coprocessor_fwversion, rpc__resp__get_coprocessor_fw_version),
    MESSAGE(RESP_WIFI_SCAN_GET_AP_RECORD, resp_wifi_scan_get_ap_record, rpc__resp__wifi_scan_get_ap_record),
    MESSAGE(RESP_WIFI_STA_TWT_CONFIG, resp_wifi_sta_twt_config, rpc__resp__wifi_sta_twt_config),
    MESSAGE(RESP_WIFI_SET_OKC_SUPPORT, resp_wifi_set_okc_support, rpc__resp__wifi_set_okc_support),
    MESSAGE(RESP_IFACE_MAC_ADDR_SET_GET, resp_iface_mac_addr_set_get, rpc__resp__iface_mac_addr_set_get),
    MESSAGE(RESP_CUSTOM_RPC, resp_custom_rpc, rpc__resp__custom_rpc),
    MESSAGE(RESP_SET_CONTEXT, resp_set_context, rpc__resp__set_context),
    MESSAGE(EVENT_ESP_INIT, event_esp_init, rpc__event__espinit),
    MESSAGE(EVENT_AP_STA_CONNECTED, event_ap_sta_connected, rpc__event__ap__sta_connected),
    MESSAGE(EVENT_AP_STA_DISCONNECTED, event_ap_sta_disconnected, rpc__event__ap__sta_disconnected),
    MESSAGE(EVENT_WIFI_EVENT_NO_ARGS, event_wifi_event_no_args, rpc__event__wifi_event_no_args),
    MESSAGE(EVENT_STA_SCAN_DONE, event_sta_scan_done, rpc__event__sta_scan_done),
    MESSAGE(EVENT_STA_CONNECTED, event_sta_connected, rpc__event__sta_connected),
    MESSAGE(EVENT_STA_DISCONNECTED, event_sta_disconnected, rpc__event__sta_disconnected),
    MESSAGE(EVENT_CUSTOM_RPC, event_custom_rpc, rpc__event__custom_rpc),
    MESSAGE(EVENT_CONTEXT, event_context, rpc__event__context),
};

#undef MESSAGE

consteval bool ordered() {
    for (std::size_t i = 1; i < fields.size(); ++i) {
        if (fields[i - 1].id >= fields[i].id) return false;
    }
    return true;
}
static_assert(ordered());

consteval std::size_t rangeCount() {
    std::size_t count = 1;
    for (std::size_t i = 1; i < fields.size(); ++i) count += fields[i].id != fields[i - 1].id + 1;
    return count;
}

/* Runs of consecutive numbers with the index of their first field, and a closing entry. */
consteval auto makeRanges() {
    std::array<ProtobufCIntRange, rangeCount() + 1> out{};
    std::size_t at = 0;
    for (std::size_t i = 0; i < fields.size(); ++i) {
        if (i == 0 || fields[i].id != fields[i - 1].id + 1) {
            out[at++] = {static_cast<int>(fields[i].id), static_cast<unsigned>(i)};
        }
    }
    out[at] = {0, static_cast<unsigned>(fields.size())};
    return out;
}
constexpr auto ranges = makeRanges();

constexpr ProtobufCMessageDescriptor descriptor{PROTOBUF_C__MESSAGE_DESCRIPTOR_MAGIC,
                                                nullptr,
                                                nullptr,
                                                nullptr,
                                                nullptr,
                                                sizeof(Rpc),
                                                fields.size(),
                                                fields.data(),
                                                nullptr,
                                                ranges.size() - 1,
                                                ranges.data(),
                                                nullptr,
                                                nullptr,
                                                nullptr,
                                                nullptr};

} // namespace

extern "C" {

void __wrap_rpc__init(Rpc *message) {
    *message = {};
    message->base.descriptor = &descriptor;
}

size_t __wrap_rpc__get_packed_size(const Rpc *message) { return protobuf_c_message_get_packed_size(&message->base); }

size_t __wrap_rpc__pack(const Rpc *message, uint8_t *out) { return protobuf_c_message_pack(&message->base, out); }

Rpc *__wrap_rpc__unpack(ProtobufCAllocator *allocator, size_t length, const uint8_t *data) {
    /* Rpc starts with its ProtobufCMessage, which protobuf-c allocates at the size given above. */
    return reinterpret_cast<Rpc *>(protobuf_c_message_unpack(&descriptor, allocator, length, data));
}

void __wrap_rpc__free_unpacked(Rpc *message, ProtobufCAllocator *allocator) {
    if (message) protobuf_c_message_free_unpacked(&message->base, allocator);
}
}
