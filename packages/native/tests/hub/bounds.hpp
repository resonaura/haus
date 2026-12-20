/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

#pragma once

#include "haus/api/router.h"
#include "haus/runtime/hub.h"

#include <cassert>
#include <cstdint>
#include <cstring>
#include <string>
#include <string_view>

namespace haus::test_bounds {

inline haus_api_response_t apiCall(haus_hub_t &hub, const char *method, const char *path, const char *body,
                                   const char *bearer, std::uint64_t nowMs) {
    haus_api_request_t req{};
    req.method = method;
    req.path = path;
    const auto revision = "ifConfig=" + std::to_string(hub.store.next_seq - 1U);
    req.query = std::string_view(method) == "GET" ? nullptr : revision.c_str();
    req.bearer_token = bearer;
    req.body = body;
    req.body_len = body != nullptr ? std::strlen(body) : 0U;
    haus_api_response_t res{};
    haus_api_handle(&hub, &req, &res, nowMs);
    return res;
}

inline void verifyDomainCopyBounds(haus_hub_t &hub, const char *bearer) {
    // A single non-binary trigger must not be rewritten as an on/off rule by an older editor.
    haus_rule_t rich{};
    rich.rule_id = 42U;
    rich.mode = HAUS_MODE_SINGLE;
    rich.trigger_count = rich.step_count = 1U;
    rich.triggers[0].kind = HAUS_TRIG_STATE;
    rich.triggers[0].u.state = {1U, HAUS_PROP_LEVEL, HAUS_TRIG_FLAG_MATCH_TO, 0, 1};
    rich.steps[0].kind = HAUS_STEP_SCENE;
    rich.steps[0].u.scene_id = 1U;
    assert(haus_hub_rule_upsert(&hub, &rich));
    const auto list = apiCall(hub, "GET", "/api/automations", nullptr, bearer, 6081ULL);
    assert(list.status == 200U && std::strstr(list.body, R"("readOnly":true)"));
    const auto before = hub.store.next_seq;
    const auto edit = apiCall(hub, "POST", "/api/automations",
                              R"({"id":42,"triggerEndpointId":1,"sceneId":1})", bearer, 6081ULL);
    assert(edit.status == 409U && std::strstr(edit.body, "automation_read_only") && hub.store.next_seq == before);
    assert(haus_hub_rule_delete(&hub, rich.rule_id));
    // Oversized group id (32 chars -> 23 + NUL) and name (44 chars -> 31 + NUL).
    const char *longId = "grp-0123456789abcdef0123456789ab";
    const char *longName = "0123456789abcdef0123456789abcdef0123456789ab";
    const std::string expectedId(longId, HAUS_HUB_ROOM_ID_MAX - 1U);
    const std::string expectedName(longName, HAUS_HUB_NAME_MAX - 1U);

    const std::string groupBody = std::string("{\"id\":\"") + longId + "\",\"name\":\"" + longName + "\"}";
    const auto gPost = apiCall(hub, "POST", "/api/groups", groupBody.c_str(), bearer, 6082ULL);
    assert(gPost.status == 201U);
    const std::string_view gPostBody(gPost.body, gPost.body_len);
    assert(gPostBody.find("\"id\":\"" + expectedId + "\"") != std::string_view::npos);

    const auto gList = apiCall(hub, "GET", "/api/groups", nullptr, bearer, 6083ULL);
    assert(gList.status == 200U);
    const std::string_view gListBody(gList.body, gList.body_len);
    assert(gListBody.find("\"id\":\"" + expectedId + "\"") != std::string_view::npos);
    assert(gListBody.find("\"name\":\"" + expectedName + "\"") != std::string_view::npos);

    // PATCH with exact-boundary (23-byte) id and omitted name falls back to bounded id.
    const std::string patchPath = "/api/groups/" + expectedId;
    const auto gPatch = apiCall(hub, "PATCH", patchPath.c_str(), "{}", bearer, 6084ULL);
    assert(gPatch.status == 200U);
    const auto gList2 = apiCall(hub, "GET", "/api/groups", nullptr, bearer, 6085ULL);
    assert(gList2.status == 200U);
    assert(std::string_view(gList2.body, gList2.body_len).find("\"name\":\"" + expectedId + "\"") !=
           std::string_view::npos);

    // Oversized schedule name (44 chars -> 31 + NUL).
    const std::string schedBody = std::string("{\"id\":9,\"name\":\"") + longName +
                                  "\",\"hour\":8,\"minute\":15,\"endpointId\":1,\"value\":1}";
    const auto sPost = apiCall(hub, "POST", "/api/schedules", schedBody.c_str(), bearer, 6086ULL);
    assert(sPost.status == 201U);
    const auto sList = apiCall(hub, "GET", "/api/schedules", nullptr, bearer, 6087ULL);
    assert(sList.status == 200U);
    assert(std::string_view(sList.body, sList.body_len).find("\"name\":\"" + expectedName + "\"") !=
           std::string_view::npos);

    // Clean up boundary-test records so subsequent reboot assertions see unchanged counts.
    assert(apiCall(hub, "DELETE", patchPath.c_str(), nullptr, bearer, 6088ULL).status == 200U);
    assert(apiCall(hub, "DELETE", "/api/schedules/9", nullptr, bearer, 6089ULL).status == 200U);
}

} // namespace haus::test_bounds
