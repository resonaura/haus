/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * SPDX-License-Identifier: MIT
 */

/*
 * Minimal MIT-licensed Windows 95 RTM (4.00.950 / i586) runtime thunks for
 * kernel32/wsock32/sync primitives expected by modern Rust std, aws-lc-sys,
 * and QuickJS-NG without introducing any post-RTM static IAT dependencies.
 */

#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif

#define InterlockedCompareExchange __haus_sdk_InterlockedCompareExchange
#define InterlockedExchangeAdd __haus_sdk_InterlockedExchangeAdd
#define TryEnterCriticalSection __haus_sdk_TryEnterCriticalSection
#define SwitchToThread __haus_sdk_SwitchToThread
#define GetSystemTimeAsFileTime __haus_sdk_GetSystemTimeAsFileTime
#define GetSystemTimePreciseAsFileTime __haus_sdk_GetSystemTimePreciseAsFileTime
#define GetFileSizeEx __haus_sdk_GetFileSizeEx
#define SetFilePointerEx __haus_sdk_SetFilePointerEx
#define IsDebuggerPresent __haus_sdk_IsDebuggerPresent
#define IsProcessorFeaturePresent __haus_sdk_IsProcessorFeaturePresent
#define InitializeCriticalSectionAndSpinCount __haus_sdk_InitializeCriticalSectionAndSpinCount
#define InitializeCriticalSectionEx __haus_sdk_InitializeCriticalSectionEx
#define InitOnceExecuteOnce __haus_sdk_InitOnceExecuteOnce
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
#define AddVectoredExceptionHandler __haus_sdk_AddVectoredExceptionHandler
#define RtlCaptureContext __haus_sdk_RtlCaptureContext
#define FlsAlloc __haus_sdk_FlsAlloc
#define FlsFree __haus_sdk_FlsFree
#define FlsGetValue __haus_sdk_FlsGetValue
#define FlsSetValue __haus_sdk_FlsSetValue
#define GetModuleHandleExA __haus_sdk_GetModuleHandleExA
#define GetModuleHandleExW __haus_sdk_GetModuleHandleExW
#define SetThreadStackGuarantee __haus_sdk_SetThreadStackGuarantee
#define IsThreadAFiber __haus_sdk_IsThreadAFiber
#define AreFileApisANSI __haus_sdk_AreFileApisANSI
#define GetFileInformationByHandleEx __haus_sdk_GetFileInformationByHandleEx
#define SetFileInformationByHandle __haus_sdk_SetFileInformationByHandle
#define GetFinalPathNameByHandleW __haus_sdk_GetFinalPathNameByHandleW
#define LockFileEx __haus_sdk_LockFileEx
#define CancelIo __haus_sdk_CancelIo
#define SetWaitableTimer __haus_sdk_SetWaitableTimer
#define CreateWaitableTimerExW __haus_sdk_CreateWaitableTimerExW
#define InitializeProcThreadAttributeList __haus_sdk_InitializeProcThreadAttributeList
#define UpdateProcThreadAttribute __haus_sdk_UpdateProcThreadAttribute
#define DeleteProcThreadAttributeList __haus_sdk_DeleteProcThreadAttributeList
#define GetProcessId __haus_sdk_GetProcessId
#define GetUserProfileDirectoryW __haus_sdk_GetUserProfileDirectoryW
#define GetTimeZoneInformationForYear __haus_sdk_GetTimeZoneInformationForYear

#include <winsock.h>
#include <windows.h>
#include <stddef.h>
#include <stdint.h>

#undef InterlockedCompareExchange
#undef InterlockedExchangeAdd
#undef TryEnterCriticalSection
#undef SwitchToThread
#undef GetSystemTimeAsFileTime
#undef GetSystemTimePreciseAsFileTime
#undef GetFileSizeEx
#undef SetFilePointerEx
#undef IsDebuggerPresent
#undef IsProcessorFeaturePresent
#undef InitializeCriticalSectionAndSpinCount
#undef InitializeCriticalSectionEx
#undef InitOnceExecuteOnce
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
#undef AddVectoredExceptionHandler
#undef RtlCaptureContext
#undef FlsAlloc
#undef FlsFree
#undef FlsGetValue
#undef FlsSetValue
#undef GetModuleHandleExA
#undef GetModuleHandleExW
#undef SetThreadStackGuarantee
#undef IsThreadAFiber
#undef AreFileApisANSI
#undef GetFileInformationByHandleEx
#undef SetFileInformationByHandle
#undef GetFinalPathNameByHandleW
#undef LockFileEx
#undef CancelIo
#undef SetWaitableTimer
#undef CreateWaitableTimerExW
#undef InitializeProcThreadAttributeList
#undef UpdateProcThreadAttribute
#undef DeleteProcThreadAttributeList
#undef GetProcessId
#undef GetUserProfileDirectoryW
#undef GetTimeZoneInformationForYear

#ifndef ERROR_CALL_NOT_IMPLEMENTED
#define ERROR_CALL_NOT_IMPLEMENTED 120L
#endif
#ifndef ERROR_INVALID_PARAMETER
#define ERROR_INVALID_PARAMETER 87L
#endif
#ifndef ERROR_TIMEOUT
#define ERROR_TIMEOUT 1460L
#endif
#ifndef CONTEXT_CONTROL
#define CONTEXT_CONTROL 0x00010001UL
#endif
#ifndef CONTEXT_INTEGER
#define CONTEXT_INTEGER 0x00010002UL
#endif

static LONG haus_cas32(volatile LONG *dest, LONG exch, LONG cmp) {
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

static LONG haus_xadd32(volatile LONG *dest, LONG val) {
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

PVOID WINAPI InterlockedCompareExchange(PVOID volatile *Destination, PVOID Exchange, PVOID Comperand) {
    return (PVOID)haus_cas32((volatile LONG *)Destination, (LONG)Exchange, (LONG)Comperand);
}

LONG WINAPI InterlockedExchangeAdd(LONG volatile *Addend, LONG Value) {
    return haus_xadd32(Addend, Value);
}

BOOL WINAPI SwitchToThread(void) {
    Sleep(0);
    return TRUE;
}

BOOL WINAPI TryEnterCriticalSection(LPCRITICAL_SECTION cs) {
    typedef BOOL (WINAPI *TryEnterFn)(LPCRITICAL_SECTION);
    static LONG init_state = 0;
    static TryEnterFn host_fn = NULL;
    if (init_state == 0) {
        HMODULE k32 = GetModuleHandleA("kernel32.dll");
        if (k32) host_fn = (TryEnterFn)(void *)GetProcAddress(k32, "TryEnterCriticalSection");
        haus_cas32(&init_state, 1, 0);
    }
    if (host_fn) return host_fn(cs);
    EnterCriticalSection(cs);
    return TRUE;
}

void WINAPI GetSystemTimeAsFileTime(LPFILETIME ft) {
    SYSTEMTIME st;
    GetSystemTime(&st);
    SystemTimeToFileTime(&st, ft);
}

void WINAPI GetSystemTimePreciseAsFileTime(LPFILETIME ft) {
    GetSystemTimeAsFileTime(ft);
}

BOOL WINAPI GetFileSizeEx(HANDLE hFile, PLARGE_INTEGER lpFileSize) {
    DWORD hi = 0;
    DWORD lo = GetFileSize(hFile, &hi);
    if (lo == 0xFFFFFFFFu && GetLastError() != NO_ERROR) return FALSE;
    if (lpFileSize) {
        lpFileSize->LowPart = lo;
        lpFileSize->HighPart = (LONG)hi;
    }
    return TRUE;
}

BOOL WINAPI SetFilePointerEx(HANDLE hFile, LARGE_INTEGER liDist, PLARGE_INTEGER lpNewPos, DWORD method) {
    LONG hi = liDist.HighPart;
    DWORD lo = SetFilePointer(hFile, (LONG)liDist.LowPart, &hi, method);
    if (lo == 0xFFFFFFFFu && GetLastError() != NO_ERROR) return FALSE;
    if (lpNewPos) {
        lpNewPos->LowPart = lo;
        lpNewPos->HighPart = hi;
    }
    return TRUE;
}

BOOL WINAPI IsDebuggerPresent(void) {
    typedef BOOL (WINAPI *IsDbgFn)(void);
    static LONG init_state = 0;
    static IsDbgFn host_fn = NULL;
    if (init_state == 0) {
        HMODULE k32 = GetModuleHandleA("kernel32.dll");
        if (k32) host_fn = (IsDbgFn)(void *)GetProcAddress(k32, "IsDebuggerPresent");
        haus_cas32(&init_state, 1, 0);
    }
    return host_fn ? host_fn() : FALSE;
}

static uint32_t haus_cpuid_edx(void) {
#if defined(_M_IX86) || defined(__i386__)
    uint32_t out_edx = 0;
    __asm {
        pushfd
        pop eax
        mov ecx, eax
        xor eax, 0x200000
        push eax
        popfd
        pushfd
        pop eax
        xor eax, ecx
        je no_cpuid
        mov eax, 1
        cpuid
        mov out_edx, edx
    no_cpuid:
    }
    return out_edx;
#else
    return 0;
#endif
}

BOOL WINAPI IsProcessorFeaturePresent(DWORD feature) {
    uint32_t edx = haus_cpuid_edx();
    switch (feature) {
        case 0: /* PF_FLOATING_POINT_EMULATED */ return FALSE;
        case 2: /* PF_COMPARE_EXCHANGE_DOUBLE */ return (edx & (1u << 8)) != 0;
        case 3: /* PF_MMX_INSTRUCTIONS_AVAILABLE */ return (edx & (1u << 23)) != 0;
        case 6: /* PF_XMMI_INSTRUCTIONS_AVAILABLE (SSE) */ return FALSE;
        case 10: /* PF_XMMI64_INSTRUCTIONS_AVAILABLE (SSE2) */ return FALSE;
        case 8: /* PF_RDTSC_INSTRUCTION_AVAILABLE */ return (edx & (1u << 4)) != 0;
        default: return FALSE;
    }
}

PVOID WINAPI AddVectoredExceptionHandler(ULONG first, PVOID handler) {
    (void)first; (void)handler; return NULL;
}

void WINAPI RtlCaptureContext(PCONTEXT ctx) {
    if (!ctx) return;
    {
        unsigned char *p = (unsigned char *)ctx;
        for (size_t i = 0; i < sizeof(CONTEXT); ++i) p[i] = 0;
    }
    ctx->ContextFlags = CONTEXT_CONTROL | CONTEXT_INTEGER;
#if defined(_M_IX86) || defined(__i386__)
    {
        DWORD r_ebp = 0, r_esp = 0, r_eip = 0;
        __asm {
            mov eax, [ebp]
            mov r_ebp, eax
            lea eax, [ebp + 8]
            mov r_esp, eax
            mov eax, [ebp + 4]
            mov r_eip, eax
        }
        ctx->Ebp = r_ebp;
        ctx->Esp = r_esp;
        ctx->Eip = r_eip;
    }
#endif
}

typedef void (WINAPI *HAUS_FLS_CB)(void *);
DWORD WINAPI FlsAlloc(HAUS_FLS_CB cb) { (void)cb; return TlsAlloc(); }
BOOL WINAPI FlsFree(DWORD idx) { return TlsFree(idx); }
PVOID WINAPI FlsGetValue(DWORD idx) { return TlsGetValue(idx); }
BOOL WINAPI FlsSetValue(DWORD idx, PVOID val) { return TlsSetValue(idx, val); }
BOOL WINAPI SetThreadStackGuarantee(PULONG stack_size) { if (stack_size) *stack_size = 0; return TRUE; }
BOOL WINAPI IsThreadAFiber(void) { return FALSE; }
BOOL WINAPI AreFileApisANSI(void) { return TRUE; }

BOOL WINAPI GetModuleHandleExA(DWORD flags, LPCSTR name, HMODULE *out) {
    if (!out) { SetLastError(ERROR_INVALID_PARAMETER); return FALSE; }
    *out = NULL;
    if (flags & 0x00000004u) {
        MEMORY_BASIC_INFORMATION mbi;
        if (VirtualQuery((const void *)name, &mbi, sizeof(mbi))) {
            *out = (HMODULE)mbi.AllocationBase;
            return *out != NULL;
        }
        return FALSE;
    }
    *out = GetModuleHandleA(name);
    return *out != NULL;
}

BOOL WINAPI GetModuleHandleExW(DWORD flags, LPCWSTR name, HMODULE *out) {
    char buf[520];
    if (!out) { SetLastError(ERROR_INVALID_PARAMETER); return FALSE; }
    if ((flags & 0x00000004u) || !name) return GetModuleHandleExA(flags, (LPCSTR)name, out);
    WideCharToMultiByte(CP_ACP, 0, name, -1, buf, (int)sizeof(buf), NULL, NULL);
    return GetModuleHandleExA(flags, buf, out);
}

BOOL WINAPI GetFileInformationByHandleEx(HANDLE h, int cls, void *info, DWORD sz) {
    (void)h; (void)cls; (void)info; (void)sz;
    SetLastError(ERROR_CALL_NOT_IMPLEMENTED); return FALSE;
}
BOOL WINAPI SetFileInformationByHandle(HANDLE h, int cls, void *info, DWORD sz) {
    (void)h; (void)cls; (void)info; (void)sz;
    SetLastError(ERROR_CALL_NOT_IMPLEMENTED); return FALSE;
}
DWORD WINAPI GetFinalPathNameByHandleW(HANDLE h, LPWSTR out, DWORD len, DWORD flags) {
    (void)h; (void)out; (void)len; (void)flags;
    SetLastError(ERROR_CALL_NOT_IMPLEMENTED); return 0;
}
BOOL WINAPI LockFileEx(HANDLE h, DWORD f, DWORD r, DWORD lo, DWORD hi, LPOVERLAPPED ov) {
    (void)h; (void)f; (void)r; (void)lo; (void)hi; (void)ov;
    SetLastError(ERROR_CALL_NOT_IMPLEMENTED); return FALSE;
}
BOOL WINAPI CancelIo(HANDLE h) { (void)h; return TRUE; }
BOOL WINAPI SetWaitableTimer(HANDLE h, const LARGE_INTEGER *d, LONG p, PVOID c, PVOID a, BOOL r) {
    (void)h; (void)d; (void)p; (void)c; (void)a; (void)r;
    SetLastError(ERROR_CALL_NOT_IMPLEMENTED); return FALSE;
}
HANDLE WINAPI CreateWaitableTimerExW(LPSECURITY_ATTRIBUTES sa, LPCWSTR n, DWORD f, DWORD a) {
    (void)sa; (void)n; (void)f; (void)a;
    SetLastError(ERROR_CALL_NOT_IMPLEMENTED); return NULL;
}
BOOL WINAPI InitializeProcThreadAttributeList(void *l, DWORD c, DWORD f, SIZE_T *s) {
    (void)l; (void)c; (void)f; (void)s;
    SetLastError(ERROR_CALL_NOT_IMPLEMENTED); return FALSE;
}
BOOL WINAPI UpdateProcThreadAttribute(void *l, DWORD f, DWORD_PTR a, void *v, SIZE_T s, void *p, SIZE_T *rs) {
    (void)l; (void)f; (void)a; (void)v; (void)s; (void)p; (void)rs;
    SetLastError(ERROR_CALL_NOT_IMPLEMENTED); return FALSE;
}
void WINAPI DeleteProcThreadAttributeList(void *l) { (void)l; }
DWORD WINAPI GetProcessId(HANDLE proc) {
    (void)proc;
    return GetCurrentProcessId();
}
BOOL WINAPI GetUserProfileDirectoryW(HANDLE tok, LPWSTR dir, LPDWORD sz) {
    (void)tok; (void)dir; (void)sz;
    SetLastError(ERROR_CALL_NOT_IMPLEMENTED); return FALSE;
}

BOOL WINAPI GetTimeZoneInformationForYear(USHORT wYear, void *pdtzi, LPTIME_ZONE_INFORMATION ptzi) {
    (void)wYear; (void)pdtzi;
    if (!ptzi) { SetLastError(ERROR_INVALID_PARAMETER); return FALSE; }
    return GetTimeZoneInformation(ptzi) != TIME_ZONE_ID_INVALID;
}

extern void __cdecl haus_win95_csprng_fill(uint8_t *out, size_t len);
void __cdecl aws_lc_0_47_0_CRYPTO_sysrand(uint8_t *out, size_t requested) {
    haus_win95_csprng_fill(out, requested);
}
