/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
// Include beside callApi in the isolated Hub vertical test.
void checkPrompt(haus_hub_t &hub, const char *token) {
    const char *path = "/api/commissioning/matter";
    const char *pending = "/api/commissioning/requests";
    const char *target = R"({"nodeId":9004,"discriminator":3840})";
    assert(callApi(hub, "GET", pending).status == 401U);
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
