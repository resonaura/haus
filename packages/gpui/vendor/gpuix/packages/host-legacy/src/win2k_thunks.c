/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

/*
 * Windows 2000 SP4 (x86 / MSVC) link-time thunks for the remaining XP+ APIs
 * imported statically by Rust std, backtrace, aws-lc-sys, and YY-Thunks:
 *   - kernel32.dll!AddVectoredExceptionHandler (XP+)
 *   - kernel32.dll!GetVolumePathNamesForVolumeNameW (XP+)
 *   - kernel32.dll!RtlCaptureContext (XP+)
 *   - ws2_32.dll!getaddrinfo (XP+)
 *   - ws2_32.dll!freeaddrinfo (XP+)
 *
 * Each entry dynamically probes the host DLL via GetProcAddress so Windows XP+
 * uses native OS implementations while Windows 2000 SP4 executes clean in-process
 * fallbacks without adding static XP+ IAT dependencies.
 */

#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#ifndef _WINSOCK_DEPRECATED_NO_WARNINGS
#define _WINSOCK_DEPRECATED_NO_WARNINGS
#endif

#define AddVectoredExceptionHandler __haus_sdk_AddVectoredExceptionHandler
#define GetVolumePathNamesForVolumeNameW __haus_sdk_GetVolumePathNamesForVolumeNameW
#define RtlCaptureContext __haus_sdk_RtlCaptureContext

#include <winsock2.h>
#include <windows.h>
#include <intrin.h>
#include <stddef.h>

#undef AddVectoredExceptionHandler
#undef GetVolumePathNamesForVolumeNameW
#undef RtlCaptureContext

#ifndef CONTEXT_CONTROL
#define CONTEXT_CONTROL 0x00010001UL
#endif
#ifndef CONTEXT_INTEGER
#define CONTEXT_INTEGER 0x00010002UL
#endif
#ifndef ERROR_PROC_NOT_FOUND
#define ERROR_PROC_NOT_FOUND 127L
#endif
#ifndef AI_PASSIVE
#define AI_PASSIVE 0x00000001
#endif
#ifndef AI_CANONNAME
#define AI_CANONNAME 0x00000002
#endif
#ifndef AI_NUMERICHOST
#define AI_NUMERICHOST 0x00000004
#endif
#ifndef EAI_AGAIN
#define EAI_AGAIN WSATRY_AGAIN
#endif
#ifndef EAI_FAIL
#define EAI_FAIL WSANO_RECOVERY
#endif
#ifndef EAI_FAMILY
#define EAI_FAMILY WSAEAFNOSUPPORT
#endif
#ifndef EAI_MEMORY
#define EAI_MEMORY WSA_NOT_ENOUGH_MEMORY
#endif
#ifndef EAI_NONAME
#define EAI_NONAME WSAHOST_NOT_FOUND
#endif
#ifndef EAI_SERVICE
#define EAI_SERVICE WSATYPE_NOT_FOUND
#endif
#ifndef EAI_SOCKTYPE
#define EAI_SOCKTYPE WSAESOCKTNOSUPPORT
#endif

typedef struct haus_addrinfoa {
    int ai_flags;
    int ai_family;
    int ai_socktype;
    int ai_protocol;
    size_t ai_addrlen;
    char *ai_canonname;
    struct sockaddr *ai_addr;
    struct haus_addrinfoa *ai_next;
} haus_addrinfoa_t;

typedef PVOID (WINAPI *pfn_AddVectoredExceptionHandler_t)(ULONG, PVECTORED_EXCEPTION_HANDLER);
typedef BOOL (WINAPI *pfn_GetVolumePathNamesForVolumeNameW_t)(LPCWSTR, LPWCH, DWORD, PDWORD);
typedef VOID (WINAPI *pfn_RtlCaptureContext_t)(PCONTEXT);
typedef int (WSAAPI *pfn_getaddrinfo_t)(const char *, const char *, const haus_addrinfoa_t *, haus_addrinfoa_t **);
typedef void (WSAAPI *pfn_freeaddrinfo_t)(haus_addrinfoa_t *);

static FARPROC haus_probe_proc(const char *dll_name, const char *proc_name) {
    HMODULE mod = GetModuleHandleA(dll_name);
    if (!mod) {
        mod = LoadLibraryA(dll_name);
    }
    if (!mod) {
        return NULL;
    }
    return GetProcAddress(mod, proc_name);
}

static char *haus_strdup_heap(const char *s) {
    int len;
    char *copy;
    int i;
    if (!s) {
        return NULL;
    }
    len = lstrlenA(s);
    copy = (char *)HeapAlloc(GetProcessHeap(), 0, (SIZE_T)(len + 1));
    if (!copy) {
        return NULL;
    }
    for (i = 0; i <= len; ++i) {
        copy[i] = s[i];
    }
    return copy;
}

static void haus_zero_mem(void *dst, size_t len) {
    unsigned char *p = (unsigned char *)dst;
    size_t i;
    for (i = 0; i < len; ++i) {
        p[i] = 0;
    }
}

static int haus_streq_nocase_ascii(const char *a, const char *b) {
    unsigned char ca;
    unsigned char cb;
    if (!a || !b) {
        return 0;
    }
    while (*a && *b) {
        ca = (unsigned char)*a++;
        cb = (unsigned char)*b++;
        if (ca >= 'A' && ca <= 'Z') ca = (unsigned char)(ca - 'A' + 'a');
        if (cb >= 'A' && cb <= 'Z') cb = (unsigned char)(cb - 'A' + 'a');
        if (ca != cb) {
            return 0;
        }
    }
    return *a == '\0' && *b == '\0';
}

static int haus_parse_port_decimal(const char *s, unsigned short *out_port) {
    unsigned long val = 0;
    const char *p = s;
    if (!s || !*s) {
        return 0;
    }
    while (*p) {
        if (*p < '0' || *p > '9') {
            return 0;
        }
        val = val * 10UL + (unsigned long)(*p - '0');
        if (val > 65535UL) {
            return 0;
        }
        ++p;
    }
    *out_port = (unsigned short)val;
    return 1;
}

PVOID WINAPI AddVectoredExceptionHandler(ULONG First, PVECTORED_EXCEPTION_HANDLER Handler) {
    pfn_AddVectoredExceptionHandler_t proc =
        (pfn_AddVectoredExceptionHandler_t)haus_probe_proc("kernel32.dll", "AddVectoredExceptionHandler");
    if (proc) {
        return proc(First, Handler);
    }
    SetLastError(ERROR_PROC_NOT_FOUND);
    return NULL;
}

BOOL WINAPI GetVolumePathNamesForVolumeNameW(
    LPCWSTR lpszVolumeName,
    LPWCH lpszVolumePathNames,
    DWORD cchBufferLength,
    PDWORD lpcchReturnLength
) {
    pfn_GetVolumePathNamesForVolumeNameW_t proc =
        (pfn_GetVolumePathNamesForVolumeNameW_t)haus_probe_proc(
            "kernel32.dll",
            "GetVolumePathNamesForVolumeNameW"
        );
    if (proc) {
        return proc(lpszVolumeName, lpszVolumePathNames, cchBufferLength, lpcchReturnLength);
    }
    if (lpcchReturnLength) {
        *lpcchReturnLength = 0;
    }
    SetLastError(ERROR_PROC_NOT_FOUND);
    return FALSE;
}

__declspec(noinline)
VOID WINAPI RtlCaptureContext(PCONTEXT ContextRecord) {
    pfn_RtlCaptureContext_t proc;
    if (!ContextRecord) {
        return;
    }
    proc = (pfn_RtlCaptureContext_t)haus_probe_proc("kernel32.dll", "RtlCaptureContext");
    if (!proc) {
        proc = (pfn_RtlCaptureContext_t)haus_probe_proc("ntdll.dll", "RtlCaptureContext");
    }
    if (proc) {
        proc(ContextRecord);
        return;
    }

    haus_zero_mem(ContextRecord, sizeof(*ContextRecord));
    ContextRecord->ContextFlags = CONTEXT_CONTROL | CONTEXT_INTEGER;
#if defined(_M_IX86) || defined(__i386__)
    {
        /* Caller stack pointer sits right above the single stdcall argument. */
        DWORD *arg_slot = (DWORD *)(void *)&ContextRecord;
        ContextRecord->Eip = (DWORD)_ReturnAddress();
        ContextRecord->Esp = (DWORD)(arg_slot + 1);
        ContextRecord->Ebp = *(arg_slot - 2);
    }
#endif
}

static void haus_free_win2k_list(haus_addrinfoa_t *head) {
    HANDLE heap = GetProcessHeap();
    while (head) {
        haus_addrinfoa_t *next = head->ai_next;
        if (head->ai_canonname) {
            HeapFree(heap, 0, head->ai_canonname);
        }
        if (head->ai_addr) {
            HeapFree(heap, 0, head->ai_addr);
        }
        HeapFree(heap, 0, head);
        head = next;
    }
}

static haus_addrinfoa_t *haus_alloc_v4_node(
    DWORD ip_net_order,
    unsigned short port_net_order,
    int socktype,
    int protocol,
    const char *canonname
) {
    HANDLE heap = GetProcessHeap();
    haus_addrinfoa_t *ai = (haus_addrinfoa_t *)HeapAlloc(heap, HEAP_ZERO_MEMORY, sizeof(*ai));
    struct sockaddr_in *sin = (struct sockaddr_in *)HeapAlloc(heap, HEAP_ZERO_MEMORY, sizeof(*sin));
    if (!ai || !sin) {
        if (ai) HeapFree(heap, 0, ai);
        if (sin) HeapFree(heap, 0, sin);
        return NULL;
    }

    sin->sin_family = AF_INET;
    sin->sin_port = port_net_order;
    sin->sin_addr.s_addr = ip_net_order;

    ai->ai_family = AF_INET;
    ai->ai_socktype = socktype;
    ai->ai_protocol = protocol;
    ai->ai_addrlen = sizeof(*sin);
    ai->ai_addr = (struct sockaddr *)sin;
    if (canonname) {
        ai->ai_canonname = haus_strdup_heap(canonname);
        if (!ai->ai_canonname) {
            HeapFree(heap, 0, sin);
            HeapFree(heap, 0, ai);
            return NULL;
        }
    }
    return ai;
}

int WSAAPI getaddrinfo(
    const char *nodename,
    const char *servicename,
    const haus_addrinfoa_t *hints,
    haus_addrinfoa_t **res
) {
    pfn_getaddrinfo_t proc =
        (pfn_getaddrinfo_t)haus_probe_proc("ws2_32.dll", "getaddrinfo");
    if (proc) {
        return proc(nodename, servicename, hints, res);
    }

    int flags = hints ? hints->ai_flags : 0;
    int family = hints ? hints->ai_family : AF_UNSPEC;
    int socktype = hints ? hints->ai_socktype : 0;
    int protocol = hints ? hints->ai_protocol : 0;
    unsigned short port_net = 0;

    if (!res) {
        return WSAEINVAL;
    }
    *res = NULL;

    if (!nodename && !servicename) {
        return EAI_NONAME;
    }
    if (family != AF_UNSPEC && family != AF_INET) {
        return EAI_FAMILY;
    }
    if (socktype != 0 && socktype != SOCK_STREAM && socktype != SOCK_DGRAM && socktype != SOCK_RAW) {
        return EAI_SOCKTYPE;
    }

    if (servicename && *servicename) {
        unsigned short port_host = 0;
        if (haus_parse_port_decimal(servicename, &port_host)) {
            port_net = htons(port_host);
        } else {
            const char *proto_name = NULL;
            struct servent *sv;
            if (socktype == SOCK_DGRAM || protocol == IPPROTO_UDP) {
                proto_name = "udp";
            } else if (socktype == SOCK_STREAM || protocol == IPPROTO_TCP) {
                proto_name = "tcp";
            }
            sv = getservbyname(servicename, proto_name);
            if (!sv) {
                return EAI_SERVICE;
            }
            port_net = (unsigned short)sv->s_port;
            if (socktype == 0 && sv->s_proto) {
                if (haus_streq_nocase_ascii(sv->s_proto, "tcp")) {
                    socktype = SOCK_STREAM;
                    protocol = IPPROTO_TCP;
                } else if (haus_streq_nocase_ascii(sv->s_proto, "udp")) {
                    socktype = SOCK_DGRAM;
                    protocol = IPPROTO_UDP;
                }
            }
        }
    }

    if (protocol == 0) {
        if (socktype == SOCK_STREAM) protocol = IPPROTO_TCP;
        else if (socktype == SOCK_DGRAM) protocol = IPPROTO_UDP;
    }

    if (!nodename || !*nodename) {
        DWORD addr = (flags & AI_PASSIVE) ? htonl(INADDR_ANY) : htonl(INADDR_LOOPBACK);
        haus_addrinfoa_t *node = haus_alloc_v4_node(addr, port_net, socktype, protocol, NULL);
        if (!node) {
            return EAI_MEMORY;
        }
        *res = node;
        return 0;
    }

    if (haus_streq_nocase_ascii(nodename, "255.255.255.255")) {
        haus_addrinfoa_t *node = haus_alloc_v4_node(
            0xFFFFFFFFUL,
            port_net,
            socktype,
            protocol,
            (flags & AI_CANONNAME) ? nodename : NULL
        );
        if (!node) {
            return EAI_MEMORY;
        }
        *res = node;
        return 0;
    }

    {
        unsigned long numeric_addr = inet_addr(nodename);
        if (numeric_addr != INADDR_NONE) {
            haus_addrinfoa_t *node = haus_alloc_v4_node(
                (DWORD)numeric_addr,
                port_net,
                socktype,
                protocol,
                (flags & AI_CANONNAME) ? nodename : NULL
            );
            if (!node) {
                return EAI_MEMORY;
            }
            *res = node;
            return 0;
        }
    }

    if (flags & AI_NUMERICHOST) {
        return EAI_NONAME;
    }

    {
        struct hostent *he = gethostbyname(nodename);
        haus_addrinfoa_t *head = NULL;
        haus_addrinfoa_t *tail = NULL;
        int idx;
        if (!he) {
            int err = WSAGetLastError();
            if (err == WSATRY_AGAIN) return EAI_AGAIN;
            if (err == WSANO_RECOVERY) return EAI_FAIL;
            return EAI_NONAME;
        }
        if (he->h_addrtype != AF_INET || he->h_length != 4 || !he->h_addr_list) {
            return EAI_NONAME;
        }
        for (idx = 0; he->h_addr_list[idx] != NULL; ++idx) {
            DWORD ip_net = *(const DWORD *)(const void *)he->h_addr_list[idx];
            const char *canon = (idx == 0 && (flags & AI_CANONNAME))
                ? (he->h_name ? he->h_name : nodename)
                : NULL;
            haus_addrinfoa_t *node = haus_alloc_v4_node(ip_net, port_net, socktype, protocol, canon);
            if (!node) {
                haus_free_win2k_list(head);
                return EAI_MEMORY;
            }
            if (!head) head = node;
            else tail->ai_next = node;
            tail = node;
        }
        if (!head) {
            return EAI_NONAME;
        }
        *res = head;
        return 0;
    }
}

void WSAAPI freeaddrinfo(haus_addrinfoa_t *ai) {
    pfn_freeaddrinfo_t proc =
        (pfn_freeaddrinfo_t)haus_probe_proc("ws2_32.dll", "freeaddrinfo");
    if (proc) {
        proc(ai);
        return;
    }
    haus_free_win2k_list(ai);
}
