/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
// Include beside callApi in the isolated Hub vertical test.
haus_api_response_t versionedWrite(haus_hub_t &hub, const char *path, const char *body,
                                   const char *bearer, std::uint64_t nowMs) {
    const auto query = "ifConfig=" + std::to_string(hub.store.next_seq - 1U);
    return callApi(hub, "POST", path, body, bearer, query.c_str(), nullptr, false, nowMs);
}

std::string jsonField(const haus_api_response_t &r, std::string_view key) {
    std::string pat = "\"" + std::string(key) + "\":\"";
    std::string_view body(r.body, r.body_len);
    std::size_t pos = body.find(pat);
    if (pos == std::string_view::npos) return {};
    pos += pat.size();
    std::size_t end = body.find('"', pos);
    if (end == std::string_view::npos) return {};
    return std::string(body.data() + pos, end - pos);
}

void checkPrompt(haus_hub_t &hub, const char *token) {
    const char *path = "/api/commissioning/matter";
    const char *pending = "/api/commissioning/requests";
    const char *target = R"({"nodeId":9004,"discriminator":3840})";
    assert(callApi(hub, "GET", pending).status == 401U);
    assert(callApi(hub, "POST", path, R"({"nodeId":9002,"host":"192.168.1.80","setupPin":20202021,"discriminator":3840})", token).status == 502U);
    assert(callApi(hub, "POST", path, R"({"nodeId":9005,"nested":{"setupPin":1}})", token).status == 400U);
    assert(callApi(hub, "POST", path, R"({"nodeId":9005,"nodeId":9006})", token).status == 400U);
    assert(callApi(hub, "POST", "/api/commissioning/hap", R"({"host":"192.168.1.80","port":1000})", token).status == 400U);
    assert(callApi(hub, "POST", path, target, token).status == 202U);
    const auto id = hub.pairing.id;
    assert(id && callApi(hub, "POST", path, target, token).status == 409U);
    const auto r = callApi(hub, "GET", pending, nullptr, token);
    const std::string text(r.body, r.body_len);
    assert(r.status == 200U && text.find(std::to_string(id)) != std::string::npos);
    assert(text.find("setupPin") == std::string::npos && text.find("9004") != std::string::npos);
    const auto respond = [&](unsigned node) {
        const auto data = R"({"discriminator":3840,"setupPin":20202021,"nodeId":)" +
                          std::to_string(node) + R"(,"requestId":)" + std::to_string(id) + "}";
        return callApi(hub, "POST", path, data.c_str(), token).status;
    };
    assert(respond(9005U) == 409U && hub.pairing.id == id);
    assert(respond(9004U) == 201U && !hub.pairing.id);
    assert(respond(9004U) == 409U && !hub.commissioning_busy);
}
