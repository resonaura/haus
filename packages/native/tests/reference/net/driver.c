/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

#include "haus/kitsune/driver.h"
#include "haus/pool.h"

#include <stdio.h>
#include <string.h>

static bool safe_rel_path(const char *p) {
    if (!p || p[0] != '/') return false;
    if (strstr(p, "..") != NULL || strchr(p, '\r') != NULL || strchr(p, '\n') != NULL) return false;
    return true;
}

static bool safe_method(const char *m) {
    return m && (strcmp(m, "GET") == 0 || strcmp(m, "POST") == 0 || strcmp(m, "PUT") == 0);
}

bool haus_driver_validate(const haus_driver_spec_t *spec) {
    if (!spec || spec->spec_version != 1U || spec->driver_id[0] == '\0') return false;
    if (spec->required_net_caps == 0U || spec->cmd_count == 0U ||
        spec->cmd_count > HAUS_DRIVER_MAX_CMDS)
        return false;
    if (spec->probe_path[0] != '\0' && !safe_rel_path(spec->probe_path)) return false;
    for (uint8_t i = 0; i < spec->cmd_count; ++i) {
        const haus_driver_cmd_spec_t *c = &spec->cmds[i];
        if (c->cmd_id == 0U || !safe_method(c->method) || !safe_rel_path(c->path)) return false;
        // Allow at most one "%d" format token in body_tmpl; forbid arbitrary format strings!
        const char *pct = strchr(c->body_tmpl, '%');
        if (pct) {
            if (pct[1] != 'd' || strchr(pct + 2, '%') != NULL) return false;
        }
    }
    return true;
}

bool haus_driver_match_mdns(const haus_driver_spec_t *spec, const haus_mdns_service_t *svc) {
    if (!spec || !svc || spec->mdns_service[0] == '\0') return false;
    if (strstr(svc->service_name, spec->mdns_service) == NULL) return false;
    if (spec->mdns_txt_key[0] != '\0') {
        const char *v = haus_mdns_txt_find(svc, spec->mdns_txt_key);
        if (!v) return false;
        if (spec->mdns_txt_val[0] != '\0' && strcmp(v, spec->mdns_txt_val) != 0) return false;
    }
    return true;
}

static bool quota_admit(haus_driver_quota_t *q, uint16_t max_per_min, uint64_t now_mono_ms) {
    if (!q || max_per_min == 0U) return true;
    if (q->window_start_mono_ms == 0ULL || now_mono_ms < q->window_start_mono_ms ||
        (now_mono_ms - q->window_start_mono_ms) >= 60000ULL) {
        q->window_start_mono_ms = now_mono_ms;
        q->calls_in_window = 0U;
    }
    if (q->calls_in_window >= max_per_min) {
        q->rate_limited++;
        return false;
    }
    q->calls_in_window++;
    q->total_calls++;
    return true;
}

bool haus_driver_poll_state(const haus_driver_spec_t *spec, const haus_net_policy_t *policy,
                            const haus_net_addr_t *addr, haus_driver_quota_t *quota,
                            uint64_t now_mono_ms, char *out_val, size_t val_cap) {
    if (!haus_driver_validate(spec) || !policy || !addr || spec->probe_path[0] == '\0' ||
        spec->state_json_key[0] == '\0')
        return false;
    if (!haus_net_policy_check(policy, addr, spec->required_net_caps)) {
        if (quota) quota->policy_denied++;
        return false;
    }
    if (!quota_admit(quota, spec->max_calls_per_min, now_mono_ms)) return false;

    haus_http_response_t resp;
    if (!haus_http_request(policy, addr, "GET", spec->probe_path, NULL, NULL, 0U, NULL,
                           HAUS_HTTP_DEFAULT_TIMEOUT_MS, &resp) ||
        resp.status_code != 200)
        return false;
    haus_json_stream_t st;
    haus_json_stream_init(&st, spec->state_json_key, resp.body_len + 16U);
    haus_json_stream_feed(&st, (const uint8_t *)resp.body, resp.body_len);
    if (!haus_json_stream_found(&st)) return false;
    if (out_val && val_cap > 0U) snprintf(out_val, val_cap, "%s", st.value);
    return true;
}

bool haus_driver_exec_cmd(const haus_driver_spec_t *spec, const haus_net_policy_t *policy,
                          const haus_net_addr_t *addr, haus_driver_quota_t *quota,
                          uint64_t now_mono_ms, haus_drv_cmd_id_t cmd_id, int32_t arg_value) {
    if (!haus_driver_validate(spec) || !policy || !addr) return false;
    if (!haus_net_policy_check(policy, addr, spec->required_net_caps)) {
        if (quota) quota->policy_denied++;
        return false;
    }
    const haus_driver_cmd_spec_t *cmd = NULL;
    for (uint8_t i = 0; i < spec->cmd_count; ++i) {
        if (spec->cmds[i].cmd_id == (uint8_t)cmd_id) {
            cmd = &spec->cmds[i];
            break;
        }
    }
    if (!cmd || !quota_admit(quota, spec->max_calls_per_min, now_mono_ms)) return false;

    char body[160];
    size_t blen = 0U;
    if (cmd->body_tmpl[0] != '\0') {
        const char *pct = strstr(cmd->body_tmpl, "%d");
        int n;
        if (pct) {
            size_t prefix_len = (size_t)(pct - cmd->body_tmpl);
            n = snprintf(body, sizeof(body), "%.*s%ld%s", (int)prefix_len, cmd->body_tmpl,
                         (long)arg_value, pct + 2);
        } else {
            n = snprintf(body, sizeof(body), "%s", cmd->body_tmpl);
        }
        if (n <= 0 || (size_t)n >= sizeof(body)) return false;
        blen = (size_t)n;
    }
    haus_http_response_t resp;
    return haus_http_request(policy, addr, cmd->method, cmd->path,
                             blen > 0U ? "application/json" : NULL, blen > 0U ? body : NULL, blen,
                             NULL, HAUS_HTTP_DEFAULT_TIMEOUT_MS, &resp) &&
           resp.status_code >= 200 && resp.status_code < 300;
}
