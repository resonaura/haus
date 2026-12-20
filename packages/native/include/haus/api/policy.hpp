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

inline AuthLevel classifyRoute(std::string_view method, std::string_view path) {
    if (method == "GET" && path == "/api/auth/identity") return AuthLevel::Public;
    if (method == "POST" &&
        (path == "/api/provisioning/wifi" || path == "/api/auth/challenge" || path == "/api/auth/confirm" ||
         path == "/api/auth/pair" || path == "/api/auth/resume" || path == "/api/auth/refresh" ||
         path == "/api/auth/pq/offer" || path == "/api/auth/pq/complete"))
        return AuthLevel::Public;

    // Self-logout is allowed for any authenticated session (revoking another session requires Admin in handler).
    if (method == "POST" && path == "/api/auth/logout") return AuthLevel::Guest;

    // Read-only authenticated domain/state/sync/action queries.
    if (method == "GET" &&
        (path == "/api/capabilities" || path == "/api/auth/session" || path == "/api/status" ||
         path == "/api/availability" || path == "/api/states" || path == "/api/devices" || path == "/api/endpoints" ||
         path == "/api/rooms" || path == "/api/groups" || path == "/api/scenes" || path == "/api/automations" ||
         path == "/api/automations/history" ||
         path == "/api/schedules" || path == "/api/preferences" || path == "/api/sync/heads" ||
         path == "/api/sync/changes" || path == "/api/sync/snapshot" || path == "/api/actions" ||
         startsWith(path, "/api/actions/")))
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
    if (method == "POST")
        return path == "/api/rooms" || path == "/api/groups" || path == "/api/scenes" ||
               path == "/api/automations" || path == "/api/schedules" || path == "/api/integrations/mqtt";
    if (method != "PATCH" && method != "DELETE") return false;
    return (method == "PATCH" && path == "/api/preferences") ||
           startsWith(path, "/api/devices/") || startsWith(path, "/api/rooms/") ||
           startsWith(path, "/api/groups/") || startsWith(path, "/api/scenes/") ||
           startsWith(path, "/api/automations/") || startsWith(path, "/api/schedules/");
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
