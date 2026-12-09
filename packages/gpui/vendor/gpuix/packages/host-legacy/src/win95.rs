/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

//! Stock Windows 95 RTM (`4.00.950`) process initialization, CSPRNG fallback
//! (`CryptGenRandom` probe on OSR2+/98/ME -> `ChaCha20`/`SHA-512` + `RDTSC` jitter
//! on RTM), `CSIDL_APPDATA` resolution, and `ChaCha20-Poly1305` credential store.

use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};

use aws_lc_rs::aead::{Aad, CHACHA20_POLY1305, LessSafeKey, Nonce, UnboundKey};
use rand_chacha::ChaCha20Rng;
use rand_core::{RngCore as _, SeedableRng as _};
use sha2::{Digest as _, Sha256, Sha512};

/// OS-level DPAPI (`crypt32.dll!CryptProtectData`) does not exist on Windows 95/98/ME.
pub const OS_DPAPI_AVAILABLE: bool = false;

static INPUT_ENTROPY_MIX: AtomicU64 = AtomicU64::new(0x9E37_79B9_7F4A_7C15);

/// Mixes mouse/keyboard timing entropy from UI events into the Win95 CSPRNG pool.
pub fn mix_input_entropy(sample: u64) {
    let mut cur = INPUT_ENTROPY_MIX.load(Ordering::Relaxed);
    loop {
        let next = cur
            .rotate_left(13)
            .wrapping_mul(0xBF58_476D_1CE4_E5B9)
            ^ sample;
        match INPUT_ENTROPY_MIX.compare_exchange_weak(
            cur,
            next,
            Ordering::Relaxed,
            Ordering::Relaxed,
        ) {
            Ok(_) => break,
            Err(actual) => cur = actual,
        }
    }
}

/// Active CSPRNG backend selected at runtime on Windows 95.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Win95RngSource {
    CryptoApi,
    RtmJitterChaCha20,
}

#[cfg(target_os = "windows")]
mod os_rng {
    use super::*;
    use std::ffi::c_void;

    type CryptAcquireContextAFn =
        unsafe extern "system" fn(*mut usize, *const i8, *const i8, u32, u32) -> i32;
    type CryptGenRandomFn = unsafe extern "system" fn(usize, u32, *mut u8) -> i32;

    struct CryptoApiCtx {
        hprov: usize,
        gen_random: CryptGenRandomFn,
    }

    unsafe impl Send for CryptoApiCtx {}
    unsafe impl Sync for CryptoApiCtx {}

    fn probe_cryptoapi() -> Option<&'static CryptoApiCtx> {
        static CTX: OnceLock<Option<CryptoApiCtx>> = OnceLock::new();
        CTX.get_or_init(|| unsafe {
            #[link(name = "kernel32")]
            unsafe extern "system" {
                fn LoadLibraryA(lpLibFileName: *const i8) -> *mut c_void;
                fn GetProcAddress(hModule: *mut c_void, lpProcName: *const i8) -> *mut c_void;
            }
            let advapi = LoadLibraryA(c"advapi32.dll".as_ptr());
            if advapi.is_null() {
                return None;
            }
            let acq_p = GetProcAddress(advapi, c"CryptAcquireContextA".as_ptr());
            let gen_p = GetProcAddress(advapi, c"CryptGenRandom".as_ptr());
            if acq_p.is_null() || gen_p.is_null() {
                return None;
            }
            let acq: CryptAcquireContextAFn = std::mem::transmute(acq_p);
            let gen_random: CryptGenRandomFn = std::mem::transmute(gen_p);
            let mut hprov: usize = 0;
            const PROV_RSA_FULL: u32 = 1;
            const CRYPT_VERIFYCONTEXT: u32 = 0xF000_0000;
            const CRYPT_NEWKEYSET: u32 = 0x0000_0008;
            let ok = acq(&mut hprov, std::ptr::null(), std::ptr::null(), PROV_RSA_FULL, CRYPT_VERIFYCONTEXT) != 0
                || acq(&mut hprov, std::ptr::null(), std::ptr::null(), PROV_RSA_FULL, 0) != 0
                || acq(&mut hprov, std::ptr::null(), std::ptr::null(), PROV_RSA_FULL, CRYPT_NEWKEYSET) != 0;
            if ok && hprov != 0 {
                Some(CryptoApiCtx { hprov, gen_random })
            } else {
                None
            }
        })
        .as_ref()
    }

    pub fn try_os_crypt_gen_random(out: &mut [u8]) -> bool {
        let Some(ctx) = probe_cryptoapi() else {
            return false;
        };
        unsafe { (ctx.gen_random)(ctx.hprov, out.len() as u32, out.as_mut_ptr()) != 0 }
    }

    pub fn harvest_os_entropy(hasher: &mut Sha512) {
        #[repr(C)]
        struct SystemTime {
            w: [u16; 8],
        }
        #[repr(C)]
        struct MemoryStatus {
            dw_length: u32,
            fields: [u32; 7],
        }
        #[repr(C)]
        struct Point {
            x: i32,
            y: i32,
        }
        #[link(name = "kernel32")]
        unsafe extern "system" {
            fn QueryPerformanceCounter(lpPerformanceCount: *mut i64) -> i32;
            fn GetTickCount() -> u32;
            fn GetSystemTime(lpSystemTime: *mut SystemTime);
            fn GlobalMemoryStatus(lpBuffer: *mut MemoryStatus);
            fn GetCurrentProcessId() -> u32;
            fn GetCurrentThreadId() -> u32;
            fn Sleep(dwMilliseconds: u32);
        }
        #[link(name = "user32")]
        unsafe extern "system" {
            fn GetCursorPos(lpPoint: *mut Point) -> i32;
        }
        unsafe {
            let mut qpc = 0i64;
            let _ = QueryPerformanceCounter(&mut qpc);
            hasher.update(qpc.to_le_bytes());
            hasher.update(GetTickCount().to_le_bytes());
            let mut st = SystemTime { w: [0; 8] };
            GetSystemTime(&mut st);
            for v in st.w {
                hasher.update(v.to_le_bytes());
            }
            let mut ms = MemoryStatus {
                dw_length: std::mem::size_of::<MemoryStatus>() as u32,
                fields: [0; 7],
            };
            GlobalMemoryStatus(&mut ms);
            for v in ms.fields {
                hasher.update(v.to_le_bytes());
            }
            hasher.update(GetCurrentProcessId().to_le_bytes());
            hasher.update(GetCurrentThreadId().to_le_bytes());
            let mut pt = Point { x: 0, y: 0 };
            let _ = GetCursorPos(&mut pt);
            hasher.update(pt.x.to_le_bytes());
            hasher.update(pt.y.to_le_bytes());

            for round in 0u32..32 {
                #[cfg(target_arch = "x86")]
                let t0 = core::arch::x86::_rdtsc();
                #[cfg(not(target_arch = "x86"))]
                let t0 = 0u64;
                if round % 8 == 0 {
                    Sleep(0);
                }
                let mut q = 0i64;
                let _ = QueryPerformanceCounter(&mut q);
                #[cfg(target_arch = "x86")]
                let t1 = core::arch::x86::_rdtsc();
                #[cfg(not(target_arch = "x86"))]
                let t1 = round as u64;
                hasher.update(t0.to_le_bytes());
                hasher.update(t1.wrapping_sub(t0).to_le_bytes());
                hasher.update(q.to_le_bytes());
            }
        }
    }
}

#[cfg(not(target_os = "windows"))]
mod os_rng {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    pub fn try_os_crypt_gen_random(_out: &mut [u8]) -> bool {
        false
    }

    pub fn harvest_os_entropy(hasher: &mut Sha512) {
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        hasher.update(now.to_le_bytes());
        hasher.update(std::process::id().to_le_bytes());
        let addr = (&now as *const u128) as usize;
        hasher.update(addr.to_le_bytes());
        for round in 0u32..16 {
            let t = std::time::Instant::now().elapsed().as_nanos();
            hasher.update(round.to_le_bytes());
            hasher.update(t.to_le_bytes());
        }
    }
}

fn fallback_rng() -> &'static Mutex<ChaCha20Rng> {
    static RNG: OnceLock<Mutex<ChaCha20Rng>> = OnceLock::new();
    RNG.get_or_init(|| {
        let mut hasher = Sha512::new();
        hasher.update(b"Haus-Win95-RTM-CSPRNG-v1");
        hasher.update(INPUT_ENTROPY_MIX.load(Ordering::Relaxed).to_le_bytes());
        os_rng::harvest_os_entropy(&mut hasher);
        let digest = hasher.finalize();
        let mut seed = [0u8; 32];
        seed.copy_from_slice(&digest[..32]);
        eprintln!(
            "[haus-win95] CryptGenRandom unavailable (Win95 RTM): using RDTSC/timer jitter ChaCha20+SHA-512 CSPRNG"
        );
        Mutex::new(ChaCha20Rng::from_seed(seed))
    })
}

/// Fills `out` with cryptographically strong random bytes on Win95 RTM/OSR2/98/ME.
pub fn fill_win95_random(out: &mut [u8]) -> Win95RngSource {
    if out.is_empty() {
        return Win95RngSource::CryptoApi;
    }
    if os_rng::try_os_crypt_gen_random(out) {
        return Win95RngSource::CryptoApi;
    }
    let mut guard = fallback_rng().lock().unwrap();
    guard.fill_bytes(out);
    let mix = INPUT_ENTROPY_MIX.load(Ordering::Relaxed).to_le_bytes();
    for (i, b) in out.iter_mut().enumerate() {
        *b ^= mix[i & 7];
    }
    Win95RngSource::RtmJitterChaCha20
}

/// C-ABI CSPRNG export backing Rust `std::sys::random`, `ProcessPrng`, and `aws-lc-sys`.
///
/// # Safety
/// `out` must be writable for `len` bytes when `len > 0`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn haus_win95_csprng_fill(out: *mut u8, len: usize) {
    if out.is_null() || len == 0 {
        return;
    }
    let slice = unsafe { std::slice::from_raw_parts_mut(out, len) };
    let _ = fill_win95_random(slice);
}

/// Initializes Win95 RTM runtime shims and ensures LTO retains C-ABI exports.
pub fn init_win95_process_compat() {
    let mut probe = [0u8; 16];
    let _ = fill_win95_random(&mut probe);
    core::hint::black_box(haus_win95_csprng_fill as *const ());
    #[cfg(all(target_os = "windows", feature = "target-win95"))]
    {
        crate::win95_math::keep_alive();
    }
}

/// Resolves the Haus data directory on stock Windows 95 RTM:
/// 1. `SHGetSpecialFolderLocation(CSIDL_APPDATA)` + `SHGetPathFromIDListA`
/// 2. Registry `HKCU\Software\Microsoft\Windows\CurrentVersion\Explorer\Shell Folders\AppData`
/// 3. `.\haus-data\` beside the executable.
#[cfg(target_os = "windows")]
pub fn resolve_win95_appdata_dir() -> PathBuf {
    use std::ffi::{CStr, c_void};

    #[repr(C)]
    struct IMallocVtbl {
        _qi: *const c_void,
        _addref: *const c_void,
        release: unsafe extern "system" fn(*mut IMalloc) -> u32,
        _alloc: *const c_void,
        _realloc: *const c_void,
        free: unsafe extern "system" fn(*mut IMalloc, *mut c_void),
    }
    #[repr(C)]
    struct IMalloc {
        vtbl: *const IMallocVtbl,
    }

    #[link(name = "shell32")]
    unsafe extern "system" {
        fn SHGetSpecialFolderLocation(hwnd: *mut c_void, csidl: i32, ppidl: *mut *mut c_void) -> i32;
        fn SHGetPathFromIDListA(pidl: *const c_void, pszPath: *mut i8) -> i32;
        fn SHGetMalloc(ppMalloc: *mut *mut IMalloc) -> i32;
    }

    const CSIDL_APPDATA: i32 = 0x001A;
    unsafe {
        let mut pidl: *mut c_void = std::ptr::null_mut();
        if SHGetSpecialFolderLocation(std::ptr::null_mut(), CSIDL_APPDATA, &mut pidl) == 0
            && !pidl.is_null()
        {
            let mut buf = [0i8; 260];
            let ok = SHGetPathFromIDListA(pidl, buf.as_mut_ptr()) != 0;
            let mut malloc_ptr: *mut IMalloc = std::ptr::null_mut();
            if SHGetMalloc(&mut malloc_ptr) == 0 && !malloc_ptr.is_null() {
                ((*(*malloc_ptr).vtbl).free)(malloc_ptr, pidl);
                ((*(*malloc_ptr).vtbl).release)(malloc_ptr);
            }
            if ok {
                if let Ok(s) = CStr::from_ptr(buf.as_ptr()).to_str() {
                    if !s.is_empty() {
                        return PathBuf::from(s);
                    }
                }
            }
        }
    }

    // Fallback 2: Registry HKCU\...\Explorer\Shell Folders\AppData (advapi32.dll A-API)
    unsafe {
        #[link(name = "advapi32")]
        unsafe extern "system" {
            fn RegOpenKeyExA(hKey: usize, lpSubKey: *const i8, ulOptions: u32, samDesired: u32, phkResult: *mut usize) -> i32;
            fn RegQueryValueExA(hKey: usize, lpValueName: *const i8, lpReserved: *mut u32, lpType: *mut u32, lpData: *mut u8, lpcbData: *mut u32) -> i32;
            fn RegCloseKey(hKey: usize) -> i32;
        }
        const HKEY_CURRENT_USER: usize = 0x8000_0001;
        const KEY_READ: u32 = 0x20019;
        let mut hkey: usize = 0;
        if RegOpenKeyExA(
            HKEY_CURRENT_USER,
            c"Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Shell Folders".as_ptr(),
            0,
            KEY_READ,
            &mut hkey,
        ) == 0
        {
            let mut val_type = 0u32;
            let mut data = [0u8; 520];
            let mut len = data.len() as u32;
            let rc = RegQueryValueExA(
                hkey,
                c"AppData".as_ptr(),
                std::ptr::null_mut(),
                &mut val_type,
                data.as_mut_ptr(),
                &mut len,
            );
            let _ = RegCloseKey(hkey);
            if rc == 0 && len > 1 {
                let end = data[..(len as usize)].iter().position(|&b| b == 0).unwrap_or(len as usize);
                if let Ok(s) = std::str::from_utf8(&data[..end]) {
                    if !s.is_empty() {
                        return PathBuf::from(s);
                    }
                }
            }
        }
    }

    // Fallback 3: .\haus-data beside executable
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            return dir.join("haus-data");
        }
    }
    PathBuf::from(".\\haus-data")
}

#[cfg(not(target_os = "windows"))]
pub fn resolve_win95_appdata_dir() -> PathBuf {
    std::env::temp_dir().join("haus-win95-data")
}

fn load_or_create_keystore_key(dir: &std::path::Path) -> Result<[u8; 32], String> {
    std::fs::create_dir_all(dir).map_err(|e| format!("Failed creating Win95 keystore dir: {e}"))?;
    let key_path = dir.join("win95-keystore.key");
    let mut raw_key = [0u8; 32];
    if key_path.is_file() {
        let bytes = std::fs::read(&key_path).map_err(|e| format!("Failed reading key: {e}"))?;
        if bytes.len() == 32 {
            raw_key.copy_from_slice(&bytes);
        } else {
            let _ = fill_win95_random(&mut raw_key);
            std::fs::write(&key_path, raw_key).map_err(|e| format!("Failed writing key: {e}"))?;
        }
    } else {
        let _ = fill_win95_random(&mut raw_key);
        std::fs::write(&key_path, raw_key).map_err(|e| format!("Failed writing key: {e}"))?;
    }
    if let Ok(pin) = std::env::var("HAUS_WIN95_UNLOCK_PIN") {
        if !pin.is_empty() {
            let mut h = Sha256::new();
            h.update(raw_key);
            h.update(b":haus-win95-pin:");
            h.update(pin.as_bytes());
            let derived = h.finalize();
            raw_key.copy_from_slice(&derived[..32]);
        }
    }
    Ok(raw_key)
}

fn cred_blob_path(service: &str, account: &str) -> PathBuf {
    let mut h = Sha256::new();
    h.update(service.as_bytes());
    h.update(b"\0");
    h.update(account.as_bytes());
    let digest = h.finalize();
    let mut hex = String::with_capacity(64);
    for b in digest {
        use std::fmt::Write as _;
        let _ = write!(hex, "{b:02x}");
    }
    resolve_win95_appdata_dir()
        .join("Haus GPUIX")
        .join("credentials-win95")
        .join(format!("{hex}.c20p"))
}

pub fn win95_cred_write(service: &str, account: &str, password: &str) -> Result<(), String> {
    let path = cred_blob_path(service, account);
    let dir = path.parent().ok_or_else(|| "Invalid credential path".to_string())?;
    let key_bytes = load_or_create_keystore_key(dir)?;
    let unbound = UnboundKey::new(&CHACHA20_POLY1305, &key_bytes)
        .map_err(|_| "ChaCha20-Poly1305 key init failed".to_string())?;
    let key = LessSafeKey::new(unbound);
    let mut nonce_bytes = [0u8; 12];
    let _ = fill_win95_random(&mut nonce_bytes);
    let nonce = Nonce::assume_unique_for_key(nonce_bytes);
    let mut buf = password.as_bytes().to_vec();
    let aad_str = format!("{service}\0{account}");
    key.seal_in_place_append_tag(nonce, Aad::from(aad_str.as_bytes()), &mut buf)
        .map_err(|_| "ChaCha20-Poly1305 seal failed".to_string())?;
    let mut out = Vec::with_capacity(16 + buf.len());
    out.extend_from_slice(b"H95C");
    out.extend_from_slice(&nonce_bytes);
    out.extend_from_slice(&buf);
    std::fs::write(&path, out).map_err(|e| format!("Win95 credential write failed: {e}"))
}

pub fn win95_cred_read(service: &str, account: &str) -> Result<Option<String>, String> {
    let path = cred_blob_path(service, account);
    if !path.is_file() {
        return Ok(None);
    }
    let dir = path.parent().ok_or_else(|| "Invalid credential path".to_string())?;
    let key_bytes = load_or_create_keystore_key(dir)?;
    let raw = std::fs::read(&path).map_err(|e| format!("Win95 credential read failed: {e}"))?;
    if raw.len() < 16 || &raw[..4] != b"H95C" {
        return Err("Corrupt Win95 credential blob".to_string());
    }
    let mut nonce_bytes = [0u8; 12];
    nonce_bytes.copy_from_slice(&raw[4..16]);
    let unbound = UnboundKey::new(&CHACHA20_POLY1305, &key_bytes)
        .map_err(|_| "ChaCha20-Poly1305 key init failed".to_string())?;
    let key = LessSafeKey::new(unbound);
    let mut ct = raw[16..].to_vec();
    let aad_str = format!("{service}\0{account}");
    let plain = key
        .open_in_place(Nonce::assume_unique_for_key(nonce_bytes), Aad::from(aad_str.as_bytes()), &mut ct)
        .map_err(|_| "ChaCha20-Poly1305 decrypt failed (wrong key or tampered)".to_string())?;
    String::from_utf8(plain.to_vec())
        .map(Some)
        .map_err(|e| format!("Invalid UTF-8 in Win95 credential: {e}"))
}

pub fn win95_cred_delete(service: &str, account: &str) -> Result<bool, String> {
    let path = cred_blob_path(service, account);
    if !path.exists() {
        return Ok(false);
    }
    std::fs::remove_file(&path)
        .map(|()| true)
        .map_err(|e| format!("Win95 credential delete failed: {e}"))
}
