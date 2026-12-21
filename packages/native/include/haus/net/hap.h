/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * HomeKit Accessory Protocol over IP, as a controller (C ABI of the haus/net/hap headers): discovery,
 * Pair Setup and Pair Verify, the encrypted session, the accessory database, characteristic
 * reads, writes and notifications, and an admin's pairing management. No HAP over Bluetooth.
 * Buffers come from the caller; nothing is allocated.
 */

#ifndef HAUS_NET_HAP_H
#define HAUS_NET_HAP_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "haus/net/mdns.h"
#include "haus/policy.h"

#ifdef __cplusplus
extern "C" {
#endif

#define HAUS_HAP_ID_MAX 64U
/** Work memory for one pairing exchange (pass at least this much). */
#define HAUS_HAP_WORK_BYTES 3072U
/** A session's state, opaque. */
#define HAUS_HAP_SESSION_BYTES 4096U
/** The largest identity or accessory record. */
#define HAUS_HAP_RECORD_MAX 140U

typedef enum {
    HAUS_HAP_OK = 0,
    HAUS_HAP_TRANSPORT,      /* the connection failed or ended, or the session broke */
    HAUS_HAP_MALFORMED,      /* the accessory's answer is not what HAP prescribes */
    HAUS_HAP_HTTP,           /* an HTTP status other than the expected one (http_status) */
    HAUS_HAP_ACCESSORY,      /* the accessory refused: a TLV error (tlv_error, retry_delay_s) or a HAP status (hap_status) */
    HAUS_HAP_AUTHENTICATION, /* a proof, tag or signature failed, or another accessory answered */
    HAUS_HAP_CRYPTO,         /* the platform's cryptography failed */
    HAUS_HAP_INPUT,          /* a code, identifier, value or buffer the call cannot use */
    HAUS_HAP_POLICY,         /* the network policy refused the address */
    HAUS_HAP_CAMERA,         /* a camera or video doorbell: not served on this device */
    HAUS_HAP_IDLE,           /* nothing arrived in time; the session stays open */
} haus_hap_fault_t;

typedef struct {
    haus_hap_fault_t fault;
    uint8_t tlv_error;      /* kTLVError: 2 authentication, 3 backoff, 4 max peers, 5 max tries, 6 unavailable, 7 busy */
    uint16_t http_status;
    uint32_t retry_delay_s; /* with backoff */
    int32_t hap_status;     /* the HAP status of a characteristic, or of a whole answer with HAUS_HAP_HTTP */
} haus_hap_error_t;

/** The controller: identifier (NUL-terminated) and Ed25519 key pair. */
typedef struct {
    char id[HAUS_HAP_ID_MAX + 1U];
    uint8_t seed[32];
    uint8_t pub[32];
} haus_hap_identity_t;

/** A paired accessory, or an entry of a pairing list. */
typedef struct {
    char id[HAUS_HAP_ID_MAX + 1U];
    uint8_t pub[32];
    bool admin;
} haus_hap_peer_t;

typedef struct {
    char id[HAUS_HAP_ID_MAX + 1U]; /* "XX:XX:XX:XX:XX:XX" */
    uint32_t config_number;
    uint32_t state_number;
    uint32_t category;
    uint8_t features;
    uint8_t status_flags;
    bool paired;
    bool hardware_auth;
    bool camera;
} haus_hap_advert_t;

typedef struct {
    uint64_t aid;
    uint64_t iid;
    uint64_t service_iid;
    uint32_t type;    /* Apple short code; 0 for a vendor UUID */
    uint32_t service;
    uint8_t format;   /* 1 bool, 2 uint8, 3 uint16, 4 uint32, 5 uint64, 6 int, 7 float, 8 string, 9 tlv8, 10 data */
    uint8_t perms;    /* 1 read, 2 write, 4 notify, 8 hidden, 16 timed write, 32 additional auth, 64 write response */
} haus_hap_characteristic_t;

typedef struct {
    uint32_t accessories;
    uint32_t services;
    uint32_t characteristics;
    uint32_t camera_services; /* left out of the table */
    uint32_t dropped;         /* no room in the table */
} haus_hap_census_t;

typedef enum {
    HAUS_HAP_VALUE_NULL = 0,
    HAUS_HAP_VALUE_BOOL,
    HAUS_HAP_VALUE_INT,
    HAUS_HAP_VALUE_NUMBER, /* `text` is a JSON number */
    HAUS_HAP_VALUE_STRING, /* `text` is UTF-8 */
} haus_hap_value_kind_t;

typedef struct {
    haus_hap_value_kind_t kind;
    bool flag;
    int64_t integer;
    const char *text;
    size_t text_len;
} haus_hap_value_t;

/** One characteristic of an answer or a notification; `value.text` lives during the callback. */
typedef struct {
    uint64_t aid;
    uint64_t iid;
    int32_t status; /* HAP status: 0, or -70401..-70411 */
    bool has_value;
    bool cut;       /* a string value longer than the reader keeps */
    haus_hap_value_t value;
} haus_hap_item_t;

typedef void (*haus_hap_item_fn)(void *ctx, const haus_hap_item_t *item);

/** Must not be copied or moved while open. */
typedef union {
    uint64_t align;
    uint8_t opaque[HAUS_HAP_SESSION_BYTES];
} haus_hap_session_t;

bool haus_hap_identity_create(const char *id, haus_hap_identity_t *out);
size_t haus_hap_identity_encode(const haus_hap_identity_t *in, uint8_t *out, size_t cap);
/** Refuses another kind, version or shape, and a public key that is not the seed's. */
bool haus_hap_identity_decode(const uint8_t *in, size_t len, haus_hap_identity_t *out);
size_t haus_hap_peer_encode(const haus_hap_peer_t *in, uint8_t *out, size_t cap);
bool haus_hap_peer_decode(const uint8_t *in, size_t len, haus_hap_peer_t *out);

/** A _hap._tcp record; false when it lacks what HAP requires. */
bool haus_hap_advert_read(const haus_mdns_service_t *svc, haus_hap_advert_t *out);

/**
 * Pair Setup with the accessory's code ("XXX-XX-XXX" or eight digits). With `advert`, a camera
 * is refused before connecting, Method 1 is used for hardware authentication, and the accessory
 * must answer with the advertised identifier.
 */
bool haus_hap_pair_setup(const haus_net_policy_t *policy, const haus_net_addr_t *addr, const haus_hap_identity_t *me,
                         const char *setup_code, const haus_hap_advert_t *advert, void *work, size_t work_len,
                         haus_hap_peer_t *out, haus_hap_error_t *err);

/** Pair Verify, then the session; `on_event` receives notifications whenever the session reads. */
bool haus_hap_pair_verify(const haus_net_policy_t *policy, const haus_net_addr_t *addr, const haus_hap_identity_t *me,
                          const haus_hap_peer_t *peer, void *work, size_t work_len, haus_hap_item_fn on_event,
                          void *event_ctx, haus_hap_session_t *out, haus_hap_error_t *err);
bool haus_hap_session_alive(const haus_hap_session_t *s);
bool haus_hap_session_has_pending(const haus_hap_session_t *s);
void haus_hap_session_set_event_cb(haus_hap_session_t *s, haus_hap_item_fn on_event, void *event_ctx);
void haus_hap_session_close(haus_hap_session_t *s);

/** Reads /accessories into `table`; camera services are counted and left out. */
bool haus_hap_accessories(haus_hap_session_t *s, haus_hap_characteristic_t *table, size_t cap, size_t *count,
                          haus_hap_census_t *census, haus_hap_error_t *err);

/**
 * Reads `count` characteristics (`ids` as aid, iid pairs); each comes back to `fn` as it is read,
 * with its value or its HAP status.
 */
bool haus_hap_read(haus_hap_session_t *s, const uint64_t (*ids)[2], size_t count, haus_hap_item_fn fn, void *ctx,
                   haus_hap_error_t *err);
/** Writes one value; true when the accessory reports success for it, else its HAP status is in `err`. */
bool haus_hap_write(haus_hap_session_t *s, uint64_t aid, uint64_t iid, const haus_hap_value_t *value,
                    haus_hap_error_t *err);
/** Turns notifications of one characteristic on or off, judged as a write. */
bool haus_hap_subscribe(haus_hap_session_t *s, uint64_t aid, uint64_t iid, bool enable, haus_hap_error_t *err);
/**
 * Waits up to `timeout_ms` for a message, which must be a notification; its items go to the
 * session's handler. HAUS_HAP_IDLE when none came: the session stays open.
 */
bool haus_hap_poll_event(haus_hap_session_t *s, uint32_t timeout_ms, haus_hap_error_t *err);

bool haus_hap_pairing_add(haus_hap_session_t *s, const haus_hap_peer_t *peer, haus_hap_error_t *err);
bool haus_hap_pairing_remove(haus_hap_session_t *s, const char *id, haus_hap_error_t *err);
/** The accessory's pairings (an admin's request); HAUS_HAP_INPUT when more than `cap`. */
bool haus_hap_pairing_list(haus_hap_session_t *s, haus_hap_peer_t *out, size_t cap, size_t *count,
                           haus_hap_error_t *err);

#ifdef __cplusplus
}
#endif

#endif
