/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Unified local HTTP & WebSocket API router for embedded Haus Hubs (C ABI).
 * Reuses the canonical HUB_ROUTES and auth/sync/capability contracts so Mobile, Desktop,
 * Web, and cluster peers interact with Nano, Mini, Air, and DIY Hubs uniformly.
 */

#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "haus/runtime/hub.h"

#ifdef __cplusplus
extern "C" {
#endif

#define HAUS_API_MAX_REQ_BODY 2048U
#define HAUS_API_MAX_PQ_REQ_BODY 12288U
#define HAUS_API_MAX_RESP_BODY 8192U

typedef struct {
    const char *method;        /* GET, POST, PATCH, DELETE */
    const char *path;          /* origin-form path without query, e.g. /api/devices/1/command */
    const char *query;         /* optional query string without '?', e.g. stream=history&since=0 */
    const char *bearer_token;  /* extracted Bearer token, or NULL */
    const char *if_none_match; /* optional If-None-Match header value */
    const char *body;          /* optional JSON request body */
    size_t body_len;
    bool from_softap; /* true only when received on the local SoftAP onboarding interface */
} haus_api_request_t;

typedef struct {
    uint16_t status;
    char etag[40];
    size_t body_len;
    char body[HAUS_API_MAX_RESP_BODY];
} haus_api_response_t;

/** Routes and executes one bounded local API request against `hub`. */
void haus_api_handle(haus_hub_t *hub, const haus_api_request_t *req, haus_api_response_t *res,
                     uint64_t now_ms);

/** Extracts Bearer token from an `Authorization` header value into `out` (returns true if valid). */
bool haus_api_extract_bearer(const char *auth_header, char *out, size_t out_cap);

/** Formats one WebSocket `/api/live` JSON event frame into `out`; returns length or 0 on overflow. */
size_t haus_api_format_live_event(haus_live_event_kind_t kind, uint32_t entity_id,
                                  const char *detail, uint32_t home_rev, uint32_t caps_rev,
                                  char *out, size_t out_cap);

#ifdef __cplusplus
}
#endif
