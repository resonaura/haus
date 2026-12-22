/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Explicit fail-closed route-level authorization policy for embedded Haus Hubs (Wave 1 §7.6).
 * Every route is classified into a minimum required privilege level; unknown routes and
 * mutating methods default to Admin (fail closed).
 */

#pragma once

#include "haus/auth/auth.h"

#include <cstdint>
#include <cstring>
#include <string_view>

namespace haus::api_detail {

enum class AuthLevel : std::uint8_t {
    Public = 0,      // Unauthenticated identity / pairing / SoftAP provisioning (internally gated)
    Guest = 1,       // Any authenticated session (read-only + self-logout)
    Member = 2,      // Member or Admin (operational commands & scene activation)
    NodeOrAdmin = 3, // Admin or cluster Node (history ack, cluster nodes)
    Admin = 4,       // Admin ONLY (all config mutations, commissioning, diagnostics, pairing approval)
};

inline bool startsWith(std::string_view s, std::string_view prefix) {
    return s.size() >= prefix.size() && std::string_view(s.data(), prefix.size()) == prefix;
}

inline bool endsWith(std::string_view s, std::string_view suffix) {
    return s.size() >= suffix.size() &&
           std::string_view(s.data() + s.size() - suffix.size(), suffix.size()) == suffix;
}

/** Parses an explicit role string; returns HAUS_ROLE_NONE for unknown or absent values (never defaults to ADMIN). */
inline haus_client_role_t parseExplicitRole(const char *s) {
    if (s == nullptr) return HAUS_ROLE_NONE;
    if (std::strcmp(s, "guest") == 0) return HAUS_ROLE_GUEST;
    if (std::strcmp(s, "member") == 0) return HAUS_ROLE_MEMBER;
    if (std::strcmp(s, "admin") == 0) return HAUS_ROLE_ADMIN;
    if (std::strcmp(s, "node") == 0) return HAUS_ROLE_NODE;
    return HAUS_ROLE_NONE;
}

inline bool svInList(std::string_view s, const char *const *list, std::size_t count) {
    for (std::size_t i = 0U; i < count; ++i)
        if (s == list[i]) return true;
    return false;
}

inline AuthLevel classifyRoute(std::string_view method, std::string_view path) {
    if (method == "GET" && path == "/api/auth/identity") return AuthLevel::Public;
    static constexpr const char *kPublicPost[] = {
        "/api/provisioning/wifi", "/api/auth/challenge", "/api/auth/confirm",  "/api/auth/pair",
        "/api/auth/resume",       "/api/auth/refresh",   "/api/auth/pq/offer", "/api/auth/pq/complete",
    };
    if (method == "POST" && svInList(path, kPublicPost, sizeof kPublicPost / sizeof kPublicPost[0]))
        return AuthLevel::Public;

    // Self-logout is allowed for any authenticated session (revoking another session requires Admin in handler).
    if (method == "POST" && path == "/api/auth/logout") return AuthLevel::Guest;

    // Read-only authenticated domain/state/sync/action queries.
    static constexpr const char *kGuestGet[] = {
        "/api/capabilities", "/api/auth/session",      "/api/status",       "/api/availability",
        "/api/states",       "/api/devices",           "/api/endpoints",    "/api/rooms",
        "/api/groups",       "/api/scenes",            "/api/automations",  "/api/automations/history",
        "/api/schedules",    "/api/preferences",       "/api/sync/heads",   "/api/sync/changes",
        "/api/sync/snapshot","/api/actions",           "/api/remotes/buttons",
    };
    if (method == "GET" &&
        (svInList(path, kGuestGet, sizeof kGuestGet / sizeof kGuestGet[0]) || startsWith(path, "/api/actions/")))
        return AuthLevel::Guest;

    // Operational controls: Member or Admin.
    if (method == "POST" && ((startsWith(path, "/api/devices/") && endsWith(path, "/command")) ||
                             (startsWith(path, "/api/scenes/") && endsWith(path, "/activate")) ||
                             (startsWith(path, "/api/actions/") && endsWith(path, "/cancel")) ||
                             (path.size() > 24U && startsWith(path, "/api/automations/") && endsWith(path, "/cancel")) ||
                             path == "/api/automations/events"))
        return AuthLevel::Member;

    // Cluster & durable history acknowledgement: Node or Admin.
    if ((method == "POST" && path == "/api/sync/ack") || (method == "GET" && path == "/api/cluster/nodes"))
        return AuthLevel::NodeOrAdmin;

    // Everything else (device/room/group/scene/automation/schedule/preference CRUD, commissioning,
    // integrations, pairing approvals, diagnostics, OTA, unknown paths) fails closed to Admin.
    return AuthLevel::Admin;
}

// Configuration writes participate in optimistic concurrency. Operational commands, pairing,
// commissioning and history acknowledgement have their own admission and replay rules.
inline bool configMutation(std::string_view method, std::string_view path) {
    static constexpr const char *kMutPost[] = {"/api/rooms",       "/api/groups",    "/api/scenes",
                                               "/api/automations", "/api/schedules", "/api/integrations/mqtt"};
    if (method == "POST") return svInList(path, kMutPost, sizeof kMutPost / sizeof kMutPost[0]);
    if (method != "PATCH" && method != "DELETE") return false;
    static constexpr const char *kMutPfx[] = {"/api/devices/", "/api/rooms/",       "/api/groups/",
                                              "/api/scenes/",  "/api/automations/", "/api/schedules/"};
    if (method == "PATCH" && path == "/api/preferences") return true;
    if (method == "DELETE" && path == "/api/integrations/mqtt") return true;
    for (const char *p : kMutPfx)
        if (startsWith(path, p)) return true;
    return false;
}

inline bool roleSatisfies(haus_client_role_t role, AuthLevel required) {
    switch (required) {
    case AuthLevel::Public: return true;
    case AuthLevel::Guest:
        return role == HAUS_ROLE_GUEST || role == HAUS_ROLE_MEMBER || role == HAUS_ROLE_ADMIN || role == HAUS_ROLE_NODE;
    case AuthLevel::Member: return role == HAUS_ROLE_MEMBER || role == HAUS_ROLE_ADMIN;
    case AuthLevel::NodeOrAdmin: return role == HAUS_ROLE_ADMIN || role == HAUS_ROLE_NODE;
    case AuthLevel::Admin: return role == HAUS_ROLE_ADMIN;
    }
    return false;
}

} // namespace haus::api_detail
