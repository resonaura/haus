/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { openSync, closeSync, constants, fstatSync } from 'node:fs';
import * as koffi from 'koffi';

/** Kernel lease survives pathname races and is released on process death. Never evict a live owner. */
export function touchBarLease(path: string) {
  const fd = openSync(
    path + '.lock',
    constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW,
    0o600,
  );
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.uid !== process.getuid?.() || stat.mode & 0o077)
      throw new Error('Touch Bar lease is not private.');
    const libc = koffi.load(
      process.platform === 'darwin' ? '/usr/lib/libSystem.B.dylib' : 'libc.so.6',
    );
    const flock = libc.func('int flock(int, int)');
    if (flock(fd, 2 | 4) !== 0) throw new Error('Another Haus process owns the Touch Bar bridge.');
  } catch (error) {
    closeSync(fd);
    throw error;
  }
  let released = false;
  return () => {
    if (!released) {
      released = true;
      closeSync(fd);
    }
  };
}
