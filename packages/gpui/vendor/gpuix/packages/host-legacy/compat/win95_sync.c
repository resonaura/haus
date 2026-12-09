/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * SPDX-License-Identifier: MIT
 */

/*
 * MIT-licensed WaitOnAddress, ConditionVariable, SRWLock, InitOnce, CSPRNG,
 * and NT/WinSock2 no-op fallbacks for stock Windows 95 RTM (4.00.950).
 */

#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif

#define InitializeCriticalSectionAndSpinCount __haus_sdk_InitializeCriticalSectionAndSpinCount
#define InitializeCriticalSectionEx __haus_sdk_InitializeCriticalSectionEx
#define InitOnceExecuteOnce __haus_sdk_InitOnceExecuteOnce
#define InitOnceBeginInitialize __haus_sdk_InitOnceBeginInitialize
#define InitOnceComplete __haus_sdk_InitOnceComplete
#define InitializeSRWLock __haus_sdk_InitializeSRWLock
#define AcquireSRWLockExclusive __haus_sdk_AcquireSRWLockExclusive
#define TryAcquireSRWLockExclusive __haus_sdk_TryAcquireSRWLockExclusive
#define ReleaseSRWLockExclusive __haus_sdk_ReleaseSRWLockExclusive
#define AcquireSRWLockShared __haus_sdk_AcquireSRWLockShared
#define TryAcquireSRWLockShared __haus_sdk_TryAcquireSRWLockShared
#define ReleaseSRWLockShared __haus_sdk_ReleaseSRWLockShared
#define InitializeConditionVariable __haus_sdk_InitializeConditionVariable
#define SleepConditionVariableCS __haus_sdk_SleepConditionVariableCS
#define WakeConditionVariable __haus_sdk_WakeConditionVariable
#define WakeAllConditionVariable __haus_sdk_WakeAllConditionVariable
#define WaitOnAddress __haus_sdk_WaitOnAddress
#define WakeByAddressSingle __haus_sdk_WakeByAddressSingle
#define WakeByAddressAll __haus_sdk_WakeByAddressAll
#define GetHostNameW __haus_sdk_GetHostNameW

#include <winsock.h>
#include <windows.h>
#include <stddef.h>
#include <stdint.h>

#undef InitializeCriticalSectionAndSpinCount
#undef InitializeCriticalSectionEx
#undef InitOnceExecuteOnce
#undef InitOnceBeginInitialize
#undef InitOnceComplete
#undef InitializeSRWLock
#undef AcquireSRWLockExclusive
#undef TryAcquireSRWLockExclusive
#undef ReleaseSRWLockExclusive
#undef AcquireSRWLockShared
#undef TryAcquireSRWLockShared
#undef ReleaseSRWLockShared
#undef InitializeConditionVariable
#undef SleepConditionVariableCS
#undef WakeConditionVariable
#undef WakeAllConditionVariable
#undef WaitOnAddress
#undef WakeByAddressSingle
#undef WakeByAddressAll
#undef GetHostNameW

#ifndef ERROR_CALL_NOT_IMPLEMENTED
#define ERROR_CALL_NOT_IMPLEMENTED 120L
#endif
#ifndef ERROR_TIMEOUT
#define ERROR_TIMEOUT 1460L
#endif

extern void __cdecl haus_win95_csprng_fill(uint8_t *out, size_t len);

static LONG haus_sync_cas32(volatile LONG *dest, LONG exch, LONG cmp) {
#if defined(_M_IX86) || defined(__i386__)
    LONG prev;
    __asm {
        mov ecx, dest
        mov edx, exch
        mov eax, cmp
        lock cmpxchg dword ptr [ecx], edx
        mov prev, eax
    }
    return prev;
#else
    return cmp;
#endif
}

static LONG haus_sync_xadd32(volatile LONG *dest, LONG val) {
#if defined(_M_IX86) || defined(__i386__)
    LONG prev;
    __asm {
        mov ecx, dest
        mov eax, val
        lock xadd dword ptr [ecx], eax
        mov prev, eax
    }
    return prev;
#else
    return *dest;
#endif
}

BOOL WINAPI InitializeCriticalSectionAndSpinCount(LPCRITICAL_SECTION cs, DWORD spin) {
    (void)spin;
    InitializeCriticalSection(cs);
    return TRUE;
}

BOOL WINAPI InitializeCriticalSectionEx(LPCRITICAL_SECTION cs, DWORD spin, DWORD flags) {
    (void)spin;
    (void)flags;
    InitializeCriticalSection(cs);
    return TRUE;
}

typedef BOOL (CALLBACK *HAUS_INIT_ONCE_FN)(void *InitOnce, void *Parameter, void **Context);
BOOL WINAPI InitOnceExecuteOnce(void *InitOnce, HAUS_INIT_ONCE_FN InitFn, void *Param, void **Ctx) {
    volatile LONG *state = (volatile LONG *)InitOnce;
    for (;;) {
        LONG cur = haus_sync_cas32(state, 1, 0);
        if (cur == 2) return TRUE;
        if (cur == 0) {
            void *local_ctx = Ctx ? *Ctx : NULL;
            BOOL ok = InitFn ? InitFn(InitOnce, Param, &local_ctx) : TRUE;
            if (ok) {
                if (Ctx) *Ctx = local_ctx;
                haus_sync_cas32(state, 2, 1);
                return TRUE;
            }
            haus_sync_cas32(state, 0, 1);
            return FALSE;
        }
        Sleep(0);
    }
}

BOOL WINAPI InitOnceBeginInitialize(void *InitOnce, DWORD dwFlags, PBOOL fPending, void **lpContext) {
    volatile LONG *slot = (volatile LONG *)InitOnce;
    if (!slot || !fPending) { SetLastError(ERROR_INVALID_PARAMETER); return FALSE; }
    for (;;) {
        LONG cur = *slot;
        if ((cur & 3) == 2) {
            *fPending = FALSE;
            if (lpContext) *lpContext = (void *)(uintptr_t)(cur & ~3L);
            return TRUE;
        }
        if (dwFlags & 0x00000001u) { /* INIT_ONCE_CHECK_ONLY */
            *fPending = TRUE;
            return FALSE;
        }
        if (cur == 0 && haus_sync_cas32(slot, 1, 0) == 0) {
            *fPending = TRUE;
            return TRUE;
        }
        Sleep(0);
    }
}

BOOL WINAPI InitOnceComplete(void *InitOnce, DWORD dwFlags, void *lpContext) {
    volatile LONG *slot = (volatile LONG *)InitOnce;
    if (!slot) { SetLastError(ERROR_INVALID_PARAMETER); return FALSE; }
    if (dwFlags & 0x00000004u) { /* INIT_ONCE_INIT_FAILED */
        InterlockedExchange(slot, 0);
        return TRUE;
    }
    InterlockedExchange(slot, (LONG)(((uintptr_t)lpContext & ~(uintptr_t)3u) | 2u));
    return TRUE;
}

void WINAPI InitializeSRWLock(void **lock) { *lock = NULL; }

void WINAPI AcquireSRWLockExclusive(void **lock) {
    volatile LONG *v = (volatile LONG *)lock;
    while (haus_sync_cas32(v, -1, 0) != 0) Sleep(0);
}

BOOLEAN WINAPI TryAcquireSRWLockExclusive(void **lock) {
    volatile LONG *v = (volatile LONG *)lock;
    return haus_sync_cas32(v, -1, 0) == 0;
}

void WINAPI ReleaseSRWLockExclusive(void **lock) {
    volatile LONG *v = (volatile LONG *)lock;
    haus_sync_cas32(v, 0, -1);
}

void WINAPI AcquireSRWLockShared(void **lock) {
    volatile LONG *v = (volatile LONG *)lock;
    for (;;) {
        LONG cur = *v;
        if (cur >= 0 && haus_sync_cas32(v, cur + 1, cur) == cur) return;
        Sleep(0);
    }
}

BOOLEAN WINAPI TryAcquireSRWLockShared(void **lock) {
    volatile LONG *v = (volatile LONG *)lock;
    LONG cur = *v;
    return cur >= 0 && haus_sync_cas32(v, cur + 1, cur) == cur;
}

void WINAPI ReleaseSRWLockShared(void **lock) {
    volatile LONG *v = (volatile LONG *)lock;
    haus_sync_xadd32(v, -1);
}

#define HAUS_WAIT_BUCKETS 64u
typedef struct HausWaitNode {
    const void *key;
    HANDLE event;
    struct HausWaitNode *next;
} HausWaitNode;

static volatile LONG haus_wait_locks[HAUS_WAIT_BUCKETS];
static HausWaitNode *haus_wait_heads[HAUS_WAIT_BUCKETS];

static size_t haus_wait_bucket(const void *key) {
    uintptr_t v = (uintptr_t)key;
    return (size_t)(((v >> 4) ^ (v >> 10)) & (HAUS_WAIT_BUCKETS - 1u));
}

static void haus_lock_bucket(size_t b) {
    while (haus_sync_cas32(&haus_wait_locks[b], 1, 0) != 0) Sleep(0);
}

static void haus_unlock_bucket(size_t b) {
    haus_sync_cas32(&haus_wait_locks[b], 0, 1);
}

static int haus_mem_eq(const volatile void *a, const void *b, size_t size) {
    if (size == 4) return *(const volatile uint32_t *)a == *(const uint32_t *)b;
    if (size == 1) return *(const volatile uint8_t *)a == *(const uint8_t *)b;
    if (size == 2) return *(const volatile uint16_t *)a == *(const uint16_t *)b;
    if (size == 8) return *(const volatile uint64_t *)a == *(const uint64_t *)b;
    return 0;
}

BOOL WINAPI WaitOnAddress(volatile void *Address, void *CompareAddress, size_t AddressSize, DWORD ms) {
    size_t b = haus_wait_bucket((const void *)Address);
    HANDLE ev = CreateEventA(NULL, FALSE, FALSE, NULL);
    HausWaitNode node;
    DWORD wait_res;
    if (!ev) { Sleep(0); return TRUE; }
    node.key = (const void *)Address;
    node.event = ev;
    haus_lock_bucket(b);
    if (!haus_mem_eq(Address, CompareAddress, AddressSize)) {
        haus_unlock_bucket(b);
        CloseHandle(ev);
        return TRUE;
    }
    node.next = haus_wait_heads[b];
    haus_wait_heads[b] = &node;
    haus_unlock_bucket(b);

    wait_res = WaitForSingleObject(ev, ms);

    haus_lock_bucket(b);
    {
        HausWaitNode **pp = &haus_wait_heads[b];
        while (*pp) {
            if (*pp == &node) { *pp = node.next; break; }
            pp = &(*pp)->next;
        }
    }
    haus_unlock_bucket(b);
    CloseHandle(ev);
    if (wait_res == WAIT_TIMEOUT) {
        SetLastError(ERROR_TIMEOUT);
        return FALSE;
    }
    return TRUE;
}

static void haus_wake_key(const void *key, int all) {
    size_t b = haus_wait_bucket(key);
    haus_lock_bucket(b);
    {
        HausWaitNode **pp = &haus_wait_heads[b];
        while (*pp) {
            HausWaitNode *cur = *pp;
            if (cur->key == key) {
                *pp = cur->next;
                SetEvent(cur->event);
                if (!all) break;
                continue;
            }
            pp = &cur->next;
        }
    }
    haus_unlock_bucket(b);
}

void WINAPI WakeByAddressSingle(void *Address) { haus_wake_key(Address, 0); }
void WINAPI WakeByAddressAll(void *Address) { haus_wake_key(Address, 1); }

void WINAPI InitializeConditionVariable(void **cv) { *cv = NULL; }

BOOL WINAPI SleepConditionVariableCS(void **cv, LPCRITICAL_SECTION cs, DWORD ms) {
    size_t b = haus_wait_bucket((const void *)cv);
    HANDLE ev = CreateEventA(NULL, FALSE, FALSE, NULL);
    HausWaitNode node;
    DWORD wait_res;
    if (!ev) {
        LeaveCriticalSection(cs);
        Sleep(1);
        EnterCriticalSection(cs);
        return TRUE;
    }
    node.key = (const void *)cv;
    node.event = ev;
    haus_lock_bucket(b);
    node.next = haus_wait_heads[b];
    haus_wait_heads[b] = &node;
    haus_unlock_bucket(b);

    LeaveCriticalSection(cs);
    wait_res = WaitForSingleObject(ev, ms);
    EnterCriticalSection(cs);

    haus_lock_bucket(b);
    {
        HausWaitNode **pp = &haus_wait_heads[b];
        while (*pp) {
            if (*pp == &node) { *pp = node.next; break; }
            pp = &(*pp)->next;
        }
    }
    haus_unlock_bucket(b);
    CloseHandle(ev);
    if (wait_res == WAIT_TIMEOUT) {
        SetLastError(ERROR_TIMEOUT);
        return FALSE;
    }
    return TRUE;
}

void WINAPI WakeConditionVariable(void **cv) { haus_wake_key((const void *)cv, 0); }
void WINAPI WakeAllConditionVariable(void **cv) { haus_wake_key((const void *)cv, 1); }

BOOL WINAPI ProcessPrng(PBYTE pbData, SIZE_T cbData) {
    haus_win95_csprng_fill(pbData, (size_t)cbData);
    return TRUE;
}

LONG WINAPI NtCreateFile(PHANDLE ph, DWORD acc, void *oa, void *iosb, void *alloc_sz,
    DWORD attr, DWORD shr, DWORD disp, DWORD opts, void *ea, DWORD ealen) {
    (void)ph; (void)acc; (void)oa; (void)iosb; (void)alloc_sz;
    (void)attr; (void)shr; (void)disp; (void)opts; (void)ea; (void)ealen;
    return (LONG)0xC00000BBu;
}
LONG WINAPI NtOpenFile(PHANDLE ph, DWORD acc, void *oa, void *iosb, DWORD shr, DWORD opts) {
    (void)ph; (void)acc; (void)oa; (void)iosb; (void)shr; (void)opts;
    return (LONG)0xC00000BBu;
}
LONG WINAPI NtReadFile(HANDLE h, HANDLE ev, void *apc, void *ctx, void *iosb, void *buf, ULONG len, void *off, void *key) {
    (void)h; (void)ev; (void)apc; (void)ctx; (void)iosb; (void)buf; (void)len; (void)off; (void)key;
    return (LONG)0xC00000BBu;
}
LONG WINAPI NtWriteFile(HANDLE h, HANDLE ev, void *apc, void *ctx, void *iosb, void *buf, ULONG len, void *off, void *key) {
    (void)h; (void)ev; (void)apc; (void)ctx; (void)iosb; (void)buf; (void)len; (void)off; (void)key;
    return (LONG)0xC00000BBu;
}
LONG WINAPI NtCreateNamedPipeFile(PHANDLE ph, DWORD acc, void *oa, void *iosb, DWORD shr, DWORD disp, DWORD opts,
    DWORD type, DWORD rmode, DWORD cmode, DWORD maxinst, ULONG inq, ULONG outq, void *to) {
    (void)ph; (void)acc; (void)oa; (void)iosb; (void)shr; (void)disp; (void)opts;
    (void)type; (void)rmode; (void)cmode; (void)maxinst; (void)inq; (void)outq; (void)to;
    return (LONG)0xC00000BBu;
}
ULONG WINAPI RtlNtStatusToDosError(LONG st) { (void)st; return ERROR_CALL_NOT_IMPLEMENTED; }

int WINAPI GetHostNameW(LPWSTR name, int namelen) {
    char buf[256];
    if (gethostname(buf, sizeof(buf)) != 0 || !name || namelen <= 0) return SOCKET_ERROR;
    MultiByteToWideChar(CP_ACP, 0, buf, -1, name, namelen);
    return 0;
}
int WINAPI getaddrinfo(const char *node, const char *svc, const void *hints, void **res) {
    (void)node; (void)svc; (void)hints; if (res) *res = NULL;
    return 11001;
}
void WINAPI freeaddrinfo(void *res) { (void)res; }
int WINAPI WSASocketW(int af, int t, int p, void *info, DWORD g, DWORD flags) {
    (void)info; (void)g; (void)flags;
    return (int)socket(af, t, p);
}
int WINAPI WSADuplicateSocketW(SOCKET s, DWORD pid, void *info) { (void)s; (void)pid; (void)info; return SOCKET_ERROR; }
int WINAPI WSARecv(SOCKET s, void *b, DWORD c, LPDWORD n, LPDWORD f, void *ov, void *cb) {
    (void)s; (void)b; (void)c; (void)n; (void)f; (void)ov; (void)cb; return SOCKET_ERROR;
}
int WINAPI WSASend(SOCKET s, void *b, DWORD c, LPDWORD n, LPDWORD f, void *ov, void *cb) {
    (void)s; (void)b; (void)c; (void)n; (void)f; (void)ov; (void)cb; return SOCKET_ERROR;
}
