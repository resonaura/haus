/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

//! COFF import-pointer (`.rdata$h`) emitter for x86 Win95 & Win2K thunks.
//!
//! Emits strong `__imp__Func@N` / `__imp_Func` (stdcall) and `__imp__func` (cdecl)
//! pointers with explicit `IMAGE_REL_I386_DIR32` relocations. Explicit `__imp_`
//! definitions prevent `lld-link` `LNK4217` synthetic `LocalImportChunk`s, which
//! `lld-link /OPT:REF` can leave pointing to `ImageBase + 0` (`0x00400000`).

use std::path::{Path, PathBuf};

pub(crate) const WIN2K_THUNKS: &[(&str, &str)] = &[
    ("AddVectoredExceptionHandler", "8"),
    ("GetVolumePathNamesForVolumeNameW", "16"),
    ("RtlCaptureContext", "4"),
    ("GetModuleHandleA", "4"),
    ("GetProcAddress", "8"),
    ("getaddrinfo", "16"),
    ("freeaddrinfo", "4"),
];

pub(crate) const WIN95_THUNKS: &[(&str, &str)] = &[
    ("InterlockedCompareExchange", "12"), ("InterlockedExchangeAdd", "8"),
    ("TryEnterCriticalSection", "4"), ("SwitchToThread", "0"),
    ("GetSystemTimeAsFileTime", "4"), ("GetSystemTimePreciseAsFileTime", "4"),
    ("GetFileSizeEx", "8"), ("SetFilePointerEx", "20"),
    ("IsDebuggerPresent", "0"), ("IsProcessorFeaturePresent", "4"),
    ("InitializeCriticalSectionAndSpinCount", "8"), ("InitializeCriticalSectionEx", "12"),
    ("InitOnceExecuteOnce", "16"), ("InitOnceBeginInitialize", "16"), ("InitOnceComplete", "12"),
    ("GetTimeZoneInformationForYear", "12"), ("CreateFileMappingW", "24"), ("InitializeSRWLock", "4"),
    ("AcquireSRWLockExclusive", "4"), ("TryAcquireSRWLockExclusive", "4"),
    ("ReleaseSRWLockExclusive", "4"), ("AcquireSRWLockShared", "4"),
    ("TryAcquireSRWLockShared", "4"), ("ReleaseSRWLockShared", "4"),
    ("InitializeConditionVariable", "4"), ("SleepConditionVariableCS", "12"),
    ("WakeConditionVariable", "4"), ("WakeAllConditionVariable", "4"),
    ("WaitOnAddress", "16"), ("WakeByAddressSingle", "4"), ("WakeByAddressAll", "4"),
    ("AddVectoredExceptionHandler", "8"), ("RtlCaptureContext", "4"),
    ("FlsAlloc", "4"), ("FlsFree", "4"), ("FlsGetValue", "4"), ("FlsSetValue", "8"),
    ("GetModuleHandleExA", "12"), ("GetModuleHandleExW", "12"),
    ("GetModuleHandleA", "4"), ("GetProcAddress", "8"),
    ("SetThreadStackGuarantee", "4"), ("IsThreadAFiber", "0"), ("AreFileApisANSI", "0"),
    ("GetFileInformationByHandleEx", "16"), ("SetFileInformationByHandle", "16"),
    ("GetFinalPathNameByHandleW", "16"), ("LockFileEx", "24"), ("CancelIo", "4"),
    ("SetWaitableTimer", "24"), ("CreateWaitableTimerExW", "16"),
    ("InitializeProcThreadAttributeList", "16"), ("UpdateProcThreadAttribute", "28"),
    ("DeleteProcThreadAttributeList", "4"), ("GetProcessId", "4"),
    ("GetUserProfileDirectoryW", "12"), ("lstrlenW", "4"), ("LoadLibraryW", "4"),
    ("LoadLibraryExW", "12"), ("GetModuleHandleW", "4"), ("GetModuleFileNameW", "12"),
    ("GetCommandLineW", "0"), ("GetEnvironmentStringsW", "0"),
    ("FreeEnvironmentStringsW", "4"), ("GetEnvironmentVariableW", "12"),
    ("SetEnvironmentVariableW", "8"), ("GetCurrentDirectoryW", "8"),
    ("SetCurrentDirectoryW", "4"), ("GetTempPathW", "8"),
    ("GetWindowsDirectoryW", "8"), ("GetSystemDirectoryW", "8"),
    ("GetFullPathNameW", "16"), ("CreateDirectoryW", "8"), ("RemoveDirectoryW", "4"),
    ("CreateFileW", "28"), ("DeleteFileW", "4"), ("GetFileAttributesW", "4"),
    ("SetFileAttributesW", "8"), ("CopyFileExW", "24"), ("MoveFileExW", "12"),
    ("CreateHardLinkW", "12"), ("CreateSymbolicLinkW", "12"),
    ("FindFirstFileExW", "24"), ("FindNextFileW", "8"), ("CreateEventW", "16"),
    ("CreateProcessW", "40"), ("FormatMessageW", "28"), ("OutputDebugStringW", "4"),
    ("WriteConsoleW", "20"), ("ReadConsoleW", "20"), ("CompareStringOrdinal", "20"),
    ("ProcessPrng", "8"), ("NtCreateFile", "44"), ("NtOpenFile", "24"),
    ("NtReadFile", "36"), ("NtWriteFile", "36"), ("NtCreateNamedPipeFile", "56"),
    ("RtlNtStatusToDosError", "4"), ("GetHostNameW", "8"), ("getaddrinfo", "16"),
    ("freeaddrinfo", "4"), ("WSASocketW", "24"), ("WSADuplicateSocketW", "12"),
    ("WSARecv", "28"), ("WSASend", "28"),
];

/// Local cdecl CRT & math symbols compiled into `win95_crt.c` / `win95_math.rs`
/// that UCRT headers reference with `__declspec(dllimport)` (`__imp__<sym>`).
pub(crate) const CDECL_CRT_THUNKS: &[&str] = &[
    "__acrt_iob_func",
    "__stdio_common_vfprintf",
    "__stdio_common_vsprintf",
    "__stdio_common_vsprintf_s",
    "_dclass",
    "_dsign",
    "_fdclass",
    "_time64",
    "_wassert",
    "atexit",
    "memchr",
    "memcmp",
    "memcpy",
    "memmove",
    "memset",
    "qsort_s",
    "strchr",
    "strcmp",
    "strlen",
    "strncmp",
    "strnlen",
    "strpbrk",
    "strrchr",
    "strstr",
    "acosh",
    "asinh",
    "atanh",
    "cbrt",
    "expm1",
    "frexp",
    "hypot",
    "log1p",
    "log2",
    "lrint",
    "modf",
    "scalbn",
];

pub(crate) fn emit_imp_coff(
    out_dir: &Path,
    filename: &str,
    stdcall_thunks: &[(&str, &str)],
    cdecl_thunks: &[&str],
) -> PathBuf {
    let mut target_syms = Vec::new();
    let mut imp_syms = Vec::new();
    for (name, bytes) in stdcall_thunks {
        target_syms.push(format!("_{name}@{bytes}"));
        let idx = target_syms.len() - 1;
        imp_syms.push((format!("__imp__{name}@{bytes}"), idx));
        imp_syms.push((format!("__imp_{name}"), idx));
    }
    for name in cdecl_thunks {
        target_syms.push(format!("_{name}"));
        let idx = target_syms.len() - 1;
        imp_syms.push((format!("__imp__{name}"), idx));
    }

    let sec_data = vec![0u8; imp_syms.len() * 4];
    let mut relocs = Vec::with_capacity(imp_syms.len() * 10);
    // Symbol 0 is `@feat.00`; extern target symbols occupy indices `1..=target_syms.len()`.
    for (slot_idx, &(_, target_idx)) in imp_syms.iter().enumerate() {
        let va = (slot_idx * 4) as u32;
        let sym_idx = (1 + target_idx) as u32;
        relocs.extend_from_slice(&va.to_le_bytes());
        relocs.extend_from_slice(&sym_idx.to_le_bytes());
        relocs.extend_from_slice(&0x0006u16.to_le_bytes()); // IMAGE_REL_I386_DIR32
    }

    let mut strtab = vec![0u8; 4];
    let push_sym_name = |buf: &mut Vec<u8>, name: &str, strtab: &mut Vec<u8>| {
        let bytes = name.as_bytes();
        if bytes.len() <= 8 {
            let mut short = [0u8; 8];
            short[..bytes.len()].copy_from_slice(bytes);
            buf.extend_from_slice(&short);
        } else {
            let offset = strtab.len() as u32;
            strtab.extend_from_slice(bytes);
            strtab.push(0);
            buf.extend_from_slice(&0u32.to_le_bytes());
            buf.extend_from_slice(&offset.to_le_bytes());
        }
    };

    let sym_count = 1 + target_syms.len() + imp_syms.len();
    let header_size = 20u32 + 40u32;
    let data_offset = header_size;
    let reloc_offset = data_offset + sec_data.len() as u32;
    let symtab_offset = reloc_offset + relocs.len() as u32;

    let mut obj = Vec::new();
    obj.extend_from_slice(&0x014Cu16.to_le_bytes()); // IMAGE_FILE_MACHINE_I386
    obj.extend_from_slice(&1u16.to_le_bytes()); // NumberOfSections
    obj.extend_from_slice(&0u32.to_le_bytes());
    obj.extend_from_slice(&symtab_offset.to_le_bytes());
    obj.extend_from_slice(&(sym_count as u32).to_le_bytes());
    obj.extend_from_slice(&0u16.to_le_bytes());
    obj.extend_from_slice(&0u16.to_le_bytes());

    obj.extend_from_slice(b".rdata$h");
    obj.extend_from_slice(&0u32.to_le_bytes());
    obj.extend_from_slice(&0u32.to_le_bytes());
    obj.extend_from_slice(&(sec_data.len() as u32).to_le_bytes());
    obj.extend_from_slice(&data_offset.to_le_bytes());
    obj.extend_from_slice(&reloc_offset.to_le_bytes());
    obj.extend_from_slice(&0u32.to_le_bytes());
    obj.extend_from_slice(&(imp_syms.len() as u16).to_le_bytes());
    obj.extend_from_slice(&0u16.to_le_bytes());
    obj.extend_from_slice(&0x40300040u32.to_le_bytes()); // INITIALIZED_DATA | ALIGN_4 | MEM_READ

    obj.extend_from_slice(&sec_data);
    obj.extend_from_slice(&relocs);

    // Sym 0: `@feat.00` = 1 (SafeSEH compatible)
    push_sym_name(&mut obj, "@feat.00", &mut strtab);
    obj.extend_from_slice(&1u32.to_le_bytes());
    obj.extend_from_slice(&(-1i16).to_le_bytes());
    obj.extend_from_slice(&0u16.to_le_bytes());
    obj.push(3);
    obj.push(0);

    for target in &target_syms {
        push_sym_name(&mut obj, target, &mut strtab);
        obj.extend_from_slice(&0u32.to_le_bytes());
        obj.extend_from_slice(&0i16.to_le_bytes());
        obj.extend_from_slice(&0x20u16.to_le_bytes());
        obj.push(2);
        obj.push(0);
    }

    for (slot_idx, (imp_name, _)) in imp_syms.iter().enumerate() {
        push_sym_name(&mut obj, imp_name, &mut strtab);
        obj.extend_from_slice(&((slot_idx * 4) as u32).to_le_bytes());
        obj.extend_from_slice(&1i16.to_le_bytes());
        obj.extend_from_slice(&0u16.to_le_bytes());
        obj.push(2);
        obj.push(0);
    }

    let strtab_len = (strtab.len() as u32).to_le_bytes();
    strtab[..4].copy_from_slice(&strtab_len);
    obj.extend_from_slice(&strtab);

    let imp_obj = out_dir.join(filename);
    std::fs::write(&imp_obj, obj).expect("Failed to write thunk import COFF object");
    imp_obj
}
