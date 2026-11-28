/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { lstatSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

export function touchBarSocketPath() {
  const uid = process.getuid?.();
  if (uid === undefined) throw new Error('Touch Bar requires a user session.');
  const directory = join(process.env.XDG_RUNTIME_DIR || tmpdir(), `haus-touchbar-${uid}`);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const stat = lstatSync(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== uid || stat.mode & 0o077)
    throw new Error('Touch Bar runtime directory is not private.');
  return join(directory, 'control.sock');
}
