/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

//! Open-file handle table and OS kernel file locking (`LockFileEx` on Windows,
//! `flock` on POSIX) so `apps/desktop/src/platform/owner.ts` acquires real
//! single-owner process locks without `koffi` dynamic FFI.

use std::collections::HashMap;
use std::fs::{File, OpenOptions};
use std::io::{Read, Seek, SeekFrom, Write};
use std::sync::{Arc, Mutex};

use super::node_shims::resolve_host_path;

/// Thread-safe table mapping JS synthetic file descriptors (`>= 100`) to OS [`File`]s.
pub struct FdTable {
    next_fd: i32,
    files: HashMap<i32, File>,
}

impl Default for FdTable {
    fn default() -> Self {
        Self {
            next_fd: 100,
            files: HashMap::new(),
        }
    }
}

impl FdTable {
    pub fn open(&mut self, path: &str, flags: &str) -> Result<i32, String> {
        let mut opts = OpenOptions::new();
        let create = flags.contains('+') || flags.contains('a') || flags.contains('w');
        let exclusive = flags.contains('x');
        let read = flags.contains('r') || flags.contains('+');
        let write = flags.contains('w') || flags.contains('a') || flags.contains('+');
        let append = flags.contains('a');
        let truncate = flags.contains('w') && !exclusive;

        opts.read(read).write(write).append(append).truncate(truncate);
        if exclusive {
            opts.create_new(true);
        } else if create {
            opts.create(true);
        }

        let host_path = resolve_host_path(path);
        if let Some(parent) = host_path.parent() {
            if !parent.as_os_str().is_empty() {
                let _ = std::fs::create_dir_all(parent);
            }
        }

        let file = opts.open(&host_path).map_err(|e| format!("ENOENT/open failed: {e}"))?;
        let fd = self.next_fd;
        self.next_fd = self.next_fd.saturating_add(1);
        self.files.insert(fd, file);
        Ok(fd)
    }

    pub fn close(&mut self, fd: i32) {
        self.files.remove(&fd);
    }

    pub fn read_all(&mut self, fd: i32) -> Result<Vec<u8>, String> {
        let file = self
            .files
            .get_mut(&fd)
            .ok_or_else(|| format!("EBADF: invalid fd {fd}"))?;
        file.seek(SeekFrom::Start(0)).map_err(|e| e.to_string())?;
        let mut buf = Vec::new();
        file.read_to_end(&mut buf).map_err(|e| e.to_string())?;
        Ok(buf)
    }

    pub fn write_all(&mut self, fd: i32, data: &[u8]) -> Result<(), String> {
        let file = self
            .files
            .get_mut(&fd)
            .ok_or_else(|| format!("EBADF: invalid fd {fd}"))?;
        file.write_all(data).map_err(|e| e.to_string())?;
        file.flush().map_err(|e| e.to_string())
    }

    pub fn try_lock_exclusive(&mut self, fd: i32) -> bool {
        let Some(file) = self.files.get(&fd) else {
            return false;
        };
        os_try_lock_exclusive(file)
    }
}

#[cfg(unix)]
fn os_try_lock_exclusive(file: &File) -> bool {
    use std::os::fd::AsRawFd;
    unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) == 0 }
}

#[cfg(target_os = "windows")]
fn os_try_lock_exclusive(file: &File) -> bool {
    use std::os::windows::io::AsRawHandle;
    use windows::Win32::Foundation::HANDLE;
    use windows::Win32::Storage::FileSystem::{
        LOCKFILE_EXCLUSIVE_LOCK, LOCKFILE_FAIL_IMMEDIATELY, LockFileEx,
    };
    use windows::Win32::System::IO::OVERLAPPED;
    let handle = HANDLE(file.as_raw_handle());
    let mut overlapped = OVERLAPPED::default();
    unsafe {
        LockFileEx(
            handle,
            LOCKFILE_EXCLUSIVE_LOCK | LOCKFILE_FAIL_IMMEDIATELY,
            Some(0),
            1,
            0,
            &mut overlapped,
        )
        .is_ok()
    }
}

pub type SharedFdTable = Arc<Mutex<FdTable>>;
