/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * SPDX-License-Identifier: MIT
 */

/*
 * MIT-licensed ANSI (`A`-API) wrappers for Win32 `W`-APIs and NT stubs
 * referenced internally by Rust `std` and `aws-lc-sys` when targeting
 * bone-stock Windows 95 RTM (`4.00.950`), keeping all static IATs strictly
 * confined to Win95 RTM `A`-APIs + `WideCharToMultiByte`/`MultiByteToWideChar`.
 */

#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif

#define lstrlenW __haus_sdk_lstrlenW
#define LoadLibraryW __haus_sdk_LoadLibraryW
#define LoadLibraryExW __haus_sdk_LoadLibraryExW
#define GetModuleHandleW __haus_sdk_GetModuleHandleW
#define GetModuleFileNameW __haus_sdk_GetModuleFileNameW
#define GetCommandLineW __haus_sdk_GetCommandLineW
#define GetEnvironmentStringsW __haus_sdk_GetEnvironmentStringsW
#define FreeEnvironmentStringsW __haus_sdk_FreeEnvironmentStringsW
#define GetEnvironmentVariableW __haus_sdk_GetEnvironmentVariableW
#define SetEnvironmentVariableW __haus_sdk_SetEnvironmentVariableW
#define GetCurrentDirectoryW __haus_sdk_GetCurrentDirectoryW
#define SetCurrentDirectoryW __haus_sdk_SetCurrentDirectoryW
#define GetTempPathW __haus_sdk_GetTempPathW
#define GetWindowsDirectoryW __haus_sdk_GetWindowsDirectoryW
#define GetSystemDirectoryW __haus_sdk_GetSystemDirectoryW
#define GetFullPathNameW __haus_sdk_GetFullPathNameW
#define CreateDirectoryW __haus_sdk_CreateDirectoryW
#define RemoveDirectoryW __haus_sdk_RemoveDirectoryW
#define CreateFileW __haus_sdk_CreateFileW
#define DeleteFileW __haus_sdk_DeleteFileW
#define GetFileAttributesW __haus_sdk_GetFileAttributesW
#define SetFileAttributesW __haus_sdk_SetFileAttributesW
#define CopyFileExW __haus_sdk_CopyFileExW
#define MoveFileExW __haus_sdk_MoveFileExW
#define CreateHardLinkW __haus_sdk_CreateHardLinkW
#define CreateSymbolicLinkW __haus_sdk_CreateSymbolicLinkW
#define FindFirstFileExW __haus_sdk_FindFirstFileExW
#define FindNextFileW __haus_sdk_FindNextFileW
#define CreateEventW __haus_sdk_CreateEventW
#define CreateProcessW __haus_sdk_CreateProcessW
#define FormatMessageW __haus_sdk_FormatMessageW
#define OutputDebugStringW __haus_sdk_OutputDebugStringW
#define WriteConsoleW __haus_sdk_WriteConsoleW
#define ReadConsoleW __haus_sdk_ReadConsoleW
#define CompareStringOrdinal __haus_sdk_CompareStringOrdinal
#define CreateFileMappingW __haus_sdk_CreateFileMappingW

#include <windows.h>
#include <stddef.h>
#include <stdint.h>

#undef lstrlenW
#undef LoadLibraryW
#undef LoadLibraryExW
#undef GetModuleHandleW
#undef GetModuleFileNameW
#undef GetCommandLineW
#undef GetEnvironmentStringsW
#undef FreeEnvironmentStringsW
#undef GetEnvironmentVariableW
#undef SetEnvironmentVariableW
#undef GetCurrentDirectoryW
#undef SetCurrentDirectoryW
#undef GetTempPathW
#undef GetWindowsDirectoryW
#undef GetSystemDirectoryW
#undef GetFullPathNameW
#undef CreateDirectoryW
#undef RemoveDirectoryW
#undef CreateFileW
#undef DeleteFileW
#undef GetFileAttributesW
#undef SetFileAttributesW
#undef CopyFileExW
#undef MoveFileExW
#undef CreateHardLinkW
#undef CreateSymbolicLinkW
#undef FindFirstFileExW
#undef FindNextFileW
#undef CreateEventW
#undef CreateProcessW
#undef FormatMessageW
#undef OutputDebugStringW
#undef WriteConsoleW
#undef ReadConsoleW
#undef CompareStringOrdinal
#undef CreateFileMappingW

#ifndef ERROR_CALL_NOT_IMPLEMENTED
#define ERROR_CALL_NOT_IMPLEMENTED 120L
#endif

extern void *__cdecl malloc(size_t size);
extern void __cdecl free(void *ptr);

static int haus_w2a(LPCWSTR src, char *dst, int cap) {
    if (!src) { if (dst && cap > 0) dst[0] = '\0'; return 0; }
    return WideCharToMultiByte(CP_ACP, 0, src, -1, dst, cap, NULL, NULL);
}

static char *haus_w2a_heap(LPCWSTR src) {
    int needed;
    char *buf;
    if (!src) return NULL;
    /* Strip NT extended-length prefix (`\\?\`) unsupported by Win9x ANSI APIs. */
    if (src[0] == L'\\' && src[1] == L'\\' && src[2] == L'?' && src[3] == L'\\') {
        src += 4;
    }
    needed = WideCharToMultiByte(CP_ACP, 0, src, -1, NULL, 0, NULL, NULL);
    if (needed <= 0) return NULL;
    buf = (char *)malloc((size_t)needed);
    if (!buf) return NULL;
    WideCharToMultiByte(CP_ACP, 0, src, -1, buf, needed, NULL, NULL);
    return buf;
}

static DWORD haus_a2w_buf(const char *src, LPWSTR dst, DWORD cap) {
    int needed;
    if (!src) return 0;
    needed = MultiByteToWideChar(CP_ACP, 0, src, -1, NULL, 0);
    if (needed <= 0) return 0;
    if (!dst || cap == 0) return (DWORD)needed;
    if ((DWORD)needed > cap) return (DWORD)needed;
    MultiByteToWideChar(CP_ACP, 0, src, -1, dst, (int)cap);
    return (DWORD)(needed - 1);
}

static DWORD haus_a2w_len(const char *src, int src_len, LPWSTR dst, DWORD cap) {
    int needed = MultiByteToWideChar(CP_ACP, 0, src, src_len, dst, (int)cap);
    if (needed > 0 && (DWORD)needed < cap) dst[needed] = 0;
    return (DWORD)needed;
}

int WINAPI lstrlenW(LPCWSTR s) {
    int n = 0;
    if (!s) return 0;
    while (s[n]) n++;
    return n;
}

HMODULE WINAPI LoadLibraryW(LPCWSTR name) {
    char *a = haus_w2a_heap(name);
    HMODULE m = a ? LoadLibraryA(a) : NULL;
    free(a);
    return m;
}

HMODULE WINAPI LoadLibraryExW(LPCWSTR name, HANDLE hfile, DWORD flags) {
    char *a = haus_w2a_heap(name);
    HMODULE m = a ? LoadLibraryExA(a, hfile, flags) : NULL;
    free(a);
    return m;
}

HMODULE WINAPI GetModuleHandleW(LPCWSTR name) {
    char *a = haus_w2a_heap(name);
    HMODULE m = GetModuleHandleA(a);
    free(a);
    return m;
}

DWORD WINAPI GetModuleFileNameW(HMODULE mod, LPWSTR out, DWORD cap) {
    char buf[MAX_PATH];
    DWORD len = GetModuleFileNameA(mod, buf, sizeof(buf));
    if (len == 0) return 0;
    return haus_a2w_len(buf, (int)len, out, cap);
}

LPWSTR WINAPI GetCommandLineW(void) {
    static LPWSTR cached = NULL;
    if (!cached) {
        const char *cmd = GetCommandLineA();
        int n = MultiByteToWideChar(CP_ACP, 0, cmd ? cmd : "", -1, NULL, 0);
        LPWSTR w = (LPWSTR)malloc((size_t)(n > 0 ? n : 1) * sizeof(WCHAR));
        if (w) {
            if (n > 0) MultiByteToWideChar(CP_ACP, 0, cmd, -1, w, n);
            else w[0] = 0;
            cached = w;
        }
    }
    return cached;
}

LPWCH WINAPI GetEnvironmentStringsW(void) {
    LPCH env = GetEnvironmentStrings();
    size_t total = 0;
    LPWCH out;
    if (!env) return NULL;
    if (env[0] == '\0') {
        total = 2;
    } else {
        while (env[total] != '\0' || env[total + 1] != '\0') total++;
        total += 2;
    }
    {
        int wlen = MultiByteToWideChar(CP_ACP, 0, env, (int)total, NULL, 0);
        out = (LPWCH)malloc((size_t)(wlen > 0 ? wlen : 2) * sizeof(WCHAR));
        if (out && wlen > 0) MultiByteToWideChar(CP_ACP, 0, env, (int)total, out, wlen);
        else if (out) { out[0] = 0; out[1] = 0; }
    }
    FreeEnvironmentStringsA(env);
    return out;
}

BOOL WINAPI FreeEnvironmentStringsW(LPWCH p) { free(p); return TRUE; }

DWORD WINAPI GetEnvironmentVariableW(LPCWSTR name, LPWSTR val, DWORD cap) {
    char *aname = haus_w2a_heap(name);
    char abuf[4096];
    DWORD len;
    if (!aname) return 0;
    len = GetEnvironmentVariableA(aname, abuf, sizeof(abuf));
    free(aname);
    if (len == 0) return 0;
    if (len >= sizeof(abuf)) return len;
    return haus_a2w_buf(abuf, val, cap);
}

BOOL WINAPI SetEnvironmentVariableW(LPCWSTR name, LPCWSTR val) {
    char *aname = haus_w2a_heap(name);
    char *aval = haus_w2a_heap(val);
    BOOL ok = aname ? SetEnvironmentVariableA(aname, aval) : FALSE;
    free(aname); free(aval);
    return ok;
}

DWORD WINAPI GetCurrentDirectoryW(DWORD cap, LPWSTR out) {
    char buf[MAX_PATH];
    DWORD len = GetCurrentDirectoryA(sizeof(buf), buf);
    if (len == 0) return 0;
    return haus_a2w_buf(buf, out, cap);
}

BOOL WINAPI SetCurrentDirectoryW(LPCWSTR dir) {
    char *a = haus_w2a_heap(dir);
    BOOL ok = a ? SetCurrentDirectoryA(a) : FALSE;
    free(a);
    return ok;
}

DWORD WINAPI GetTempPathW(DWORD cap, LPWSTR out) {
    char buf[MAX_PATH];
    DWORD len = GetTempPathA(sizeof(buf), buf);
    if (len == 0) return 0;
    return haus_a2w_buf(buf, out, cap);
}

UINT WINAPI GetWindowsDirectoryW(LPWSTR out, UINT cap) {
    char buf[MAX_PATH];
    UINT len = GetWindowsDirectoryA(buf, sizeof(buf));
    if (len == 0) return 0;
    return (UINT)haus_a2w_buf(buf, out, cap);
}

UINT WINAPI GetSystemDirectoryW(LPWSTR out, UINT cap) {
    char buf[MAX_PATH];
    UINT len = GetSystemDirectoryA(buf, sizeof(buf));
    if (len == 0) return 0;
    return (UINT)haus_a2w_buf(buf, out, cap);
}

DWORD WINAPI GetFullPathNameW(LPCWSTR fn, DWORD cap, LPWSTR buf, LPWSTR *file_part) {
    char *afn = haus_w2a_heap(fn);
    char abuf[MAX_PATH];
    LPSTR apart = NULL;
    DWORD len;
    if (!afn) return 0;
    len = GetFullPathNameA(afn, sizeof(abuf), abuf, &apart);
    free(afn);
    if (len == 0) return 0;
    {
        DWORD res = haus_a2w_buf(abuf, buf, cap);
        if (file_part && buf && res > 0 && res < cap) {
            *file_part = apart ? (buf + MultiByteToWideChar(CP_ACP, 0, abuf, (int)(apart - abuf), NULL, 0)) : NULL;
        }
        return res;
    }
}

BOOL WINAPI CreateDirectoryW(LPCWSTR p, LPSECURITY_ATTRIBUTES sa) {
    char *a = haus_w2a_heap(p);
    BOOL ok = a ? CreateDirectoryA(a, sa) : FALSE;
    free(a); return ok;
}
BOOL WINAPI RemoveDirectoryW(LPCWSTR p) {
    char *a = haus_w2a_heap(p);
    BOOL ok = a ? RemoveDirectoryA(a) : FALSE;
    free(a); return ok;
}
HANDLE WINAPI CreateFileW(LPCWSTR fn, DWORD acc, DWORD shr, LPSECURITY_ATTRIBUTES sa, DWORD cd, DWORD fl, HANDLE tmpl) {
    char *a = haus_w2a_heap(fn);
    /* Win95/98/ME CreateFileA rejects FILE_SHARE_DELETE (0x4), NT-only flags
       (BACKUP_SEMANTICS, POSIX_SEMANTICS, OPEN_REPARSE_POINT, SECURITY_SQOS_*),
       and NT-specific append access masks without GENERIC_WRITE (os error 87). */
    DWORD win9x_acc = acc;
    if ((win9x_acc & 0x00000004u) && !(win9x_acc & GENERIC_WRITE)) {
        win9x_acc = (win9x_acc & GENERIC_READ) | GENERIC_WRITE;
    }
    DWORD win9x_shr = shr & ~0x00000004u;
    DWORD win9x_fl = fl & ~0x033F0000u;
    HANDLE h = a ? CreateFileA(a, win9x_acc, win9x_shr, sa, cd, win9x_fl, tmpl) : INVALID_HANDLE_VALUE;
    if (h != INVALID_HANDLE_VALUE && (acc & 0x00000004u) && !(acc & 0x00000002u)) {
        SetFilePointer(h, 0, NULL, FILE_END);
    }
    free(a); return h;
}
BOOL WINAPI DeleteFileW(LPCWSTR p) {
    char *a = haus_w2a_heap(p);
    BOOL ok = a ? DeleteFileA(a) : FALSE;
    free(a); return ok;
}
DWORD WINAPI GetFileAttributesW(LPCWSTR p) {
    char *a = haus_w2a_heap(p);
    DWORD r = a ? GetFileAttributesA(a) : INVALID_FILE_ATTRIBUTES;
    free(a); return r;
}
BOOL WINAPI SetFileAttributesW(LPCWSTR p, DWORD attrs) {
    char *a = haus_w2a_heap(p);
    BOOL ok = a ? SetFileAttributesA(a, attrs) : FALSE;
    free(a); return ok;
}
BOOL WINAPI CopyFileExW(LPCWSTR src, LPCWSTR dst, PVOID cb, PVOID data, PBOOL cancel, DWORD flags) {
    (void)cb; (void)data; (void)cancel;
    char *as = haus_w2a_heap(src), *ad = haus_w2a_heap(dst);
    BOOL ok = (as && ad) ? CopyFileA(as, ad, (flags & 1u) != 0) : FALSE;
    free(as); free(ad); return ok;
}
BOOL WINAPI MoveFileExW(LPCWSTR src, LPCWSTR dst, DWORD flags) {
    char *as = haus_w2a_heap(src), *ad = haus_w2a_heap(dst);
    BOOL ok = FALSE;
    if (as && ad) {
        if (flags & 1u) DeleteFileA(ad);
        ok = MoveFileA(as, ad);
    }
    free(as); free(ad); return ok;
}
BOOL WINAPI CreateHardLinkW(LPCWSTR f, LPCWSTR ex, LPSECURITY_ATTRIBUTES sa) {
    (void)f; (void)ex; (void)sa; SetLastError(ERROR_CALL_NOT_IMPLEMENTED); return FALSE;
}
BOOLEAN WINAPI CreateSymbolicLinkW(LPCWSTR s, LPCWSTR t, DWORD flags) {
    (void)s; (void)t; (void)flags; SetLastError(ERROR_CALL_NOT_IMPLEMENTED); return FALSE;
}

static void haus_copy_find_data_a2w(const WIN32_FIND_DATAA *a, WIN32_FIND_DATAW *w) {
    w->dwFileAttributes = a->dwFileAttributes;
    w->ftCreationTime = a->ftCreationTime;
    w->ftLastAccessTime = a->ftLastAccessTime;
    w->ftLastWriteTime = a->ftLastWriteTime;
    w->nFileSizeHigh = a->nFileSizeHigh;
    w->nFileSizeLow = a->nFileSizeLow;
    w->dwReserved0 = a->dwReserved0;
    w->dwReserved1 = a->dwReserved1;
    MultiByteToWideChar(CP_ACP, 0, a->cFileName, -1, w->cFileName, MAX_PATH);
    MultiByteToWideChar(CP_ACP, 0, a->cAlternateFileName, -1, w->cAlternateFileName, 14);
}

HANDLE WINAPI FindFirstFileExW(LPCWSTR fn, int info_lvl, LPVOID data, int search_op, LPVOID filter, DWORD flags) {
    (void)info_lvl; (void)search_op; (void)filter; (void)flags;
    char *a = haus_w2a_heap(fn);
    WIN32_FIND_DATAA fd;
    HANDLE h = a ? FindFirstFileA(a, &fd) : INVALID_HANDLE_VALUE;
    free(a);
    if (h != INVALID_HANDLE_VALUE && data) haus_copy_find_data_a2w(&fd, (WIN32_FIND_DATAW *)data);
    return h;
}

BOOL WINAPI FindNextFileW(HANDLE h, LPWIN32_FIND_DATAW data) {
    WIN32_FIND_DATAA fd;
    if (!FindNextFileA(h, &fd)) return FALSE;
    if (data) haus_copy_find_data_a2w(&fd, data);
    return TRUE;
}

HANDLE WINAPI CreateEventW(LPSECURITY_ATTRIBUTES sa, BOOL mr, BOOL is, LPCWSTR name) {
    char *a = haus_w2a_heap(name);
    HANDLE h = CreateEventA(sa, mr, is, a);
    free(a); return h;
}

BOOL WINAPI CreateProcessW(LPCWSTR app, LPWSTR cmd, LPSECURITY_ATTRIBUTES psa, LPSECURITY_ATTRIBUTES tsa,
    BOOL inh, DWORD flags, LPVOID env, LPCWSTR cwd, LPSTARTUPINFOW siw, LPPROCESS_INFORMATION pi) {
    char *aapp = haus_w2a_heap(app), *acmd = haus_w2a_heap(cmd), *acwd = haus_w2a_heap(cwd);
    STARTUPINFOA sia;
    char *desk = siw && siw->lpDesktop ? haus_w2a_heap(siw->lpDesktop) : NULL;
    char *title = siw && siw->lpTitle ? haus_w2a_heap(siw->lpTitle) : NULL;
    BOOL ok;
    unsigned char *p = (unsigned char *)&sia;
    for (size_t i = 0; i < sizeof(sia); ++i) p[i] = 0;
    sia.cb = sizeof(sia);
    if (siw) {
        sia.lpDesktop = desk; sia.lpTitle = title;
        sia.dwX = siw->dwX; sia.dwY = siw->dwY;
        sia.dwXSize = siw->dwXSize; sia.dwYSize = siw->dwYSize;
        sia.dwFlags = siw->dwFlags; sia.wShowWindow = siw->wShowWindow;
        sia.hStdInput = siw->hStdInput; sia.hStdOutput = siw->hStdOutput; sia.hStdError = siw->hStdError;
    }
    ok = CreateProcessA(aapp, acmd, psa, tsa, inh, flags & ~0x00000400u, NULL, acwd, &sia, pi);
    (void)env;
    free(aapp); free(acmd); free(acwd); free(desk); free(title);
    return ok;
}

DWORD WINAPI FormatMessageW(DWORD flags, LPCVOID src, DWORD msgid, DWORD langid, LPWSTR buf, DWORD sz, va_list *args) {
    char abuf[1024];
    DWORD len = FormatMessageA((flags & ~0x00000100u), src, msgid, langid, abuf, sizeof(abuf), args);
    if (len == 0 || !buf || sz == 0) return 0;
    return haus_a2w_len(abuf, (int)len, buf, sz);
}

void WINAPI OutputDebugStringW(LPCWSTR s) {
    char *a = haus_w2a_heap(s);
    if (a) { OutputDebugStringA(a); free(a); }
}

BOOL WINAPI WriteConsoleW(HANDLE h, const void *buf, DWORD chars, LPDWORD written, LPVOID res) {
    (void)res;
    int bytes = WideCharToMultiByte(CP_ACP, 0, (LPCWSTR)buf, (int)chars, NULL, 0, NULL, NULL);
    char *abuf = bytes > 0 ? (char *)malloc((size_t)bytes) : NULL;
    DWORD wr = 0;
    BOOL ok = FALSE;
    if (abuf) {
        WideCharToMultiByte(CP_ACP, 0, (LPCWSTR)buf, (int)chars, abuf, bytes, NULL, NULL);
        ok = WriteFile(h, abuf, (DWORD)bytes, &wr, NULL);
        free(abuf);
    }
    if (written) *written = ok ? chars : 0;
    return ok;
}

BOOL WINAPI ReadConsoleW(HANDLE h, LPVOID buf, DWORD chars, LPDWORD read_cnt, LPVOID ctrl) {
    (void)ctrl;
    char *abuf = chars > 0 ? (char *)malloc((size_t)chars) : NULL;
    DWORD rd = 0;
    BOOL ok = FALSE;
    if (abuf) {
        ok = ReadFile(h, abuf, chars, &rd, NULL);
        if (ok && rd > 0) MultiByteToWideChar(CP_ACP, 0, abuf, (int)rd, (LPWSTR)buf, (int)chars);
        free(abuf);
    }
    if (read_cnt) *read_cnt = rd;
    return ok;
}

int WINAPI CompareStringOrdinal(LPCWSTR s1, int c1, LPCWSTR s2, int c2, BOOL ignore_case) {
    int i = 0;
    int n1 = c1 < 0 ? lstrlenW(s1) : c1;
    int n2 = c2 < 0 ? lstrlenW(s2) : c2;
    int lim = n1 < n2 ? n1 : n2;
    for (i = 0; i < lim; ++i) {
        WCHAR a = s1[i], b = s2[i];
        if (ignore_case) {
            if (a >= 'a' && a <= 'z') a -= 32;
            if (b >= 'a' && b <= 'z') b -= 32;
        }
        if (a < b) return 1;
        if (a > b) return 3;
    }
    if (n1 < n2) return 1;
    if (n1 > n2) return 3;
    return 2;
}

HANDLE WINAPI CreateFileMappingW(
    HANDLE hFile, LPSECURITY_ATTRIBUTES lpAttr, DWORD flProtect,
    DWORD dwMaxHigh, DWORD dwMaxLow, LPCWSTR lpName
) {
    char *name_a = lpName ? haus_w2a_heap(lpName) : NULL;
    HANDLE h = CreateFileMappingA(hFile, lpAttr, flProtect, dwMaxHigh, dwMaxLow, name_a);
    free(name_a);
    return h;
}
