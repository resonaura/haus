/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { app, BrowserWindow } from 'electron';

interface WindowsAcrylicBridge {
  decodeWindowHandle(handle: Buffer): bigint;
  applyWindowsAcrylicFallback(
    window: BrowserWindow,
    version: string,
    call?: (handle: Buffer, state: 0 | 3 | 4, tint: number) => boolean,
    reset?: boolean,
  ): boolean;
}

if (process.platform !== 'win32') {
  throw new Error('Run the native material smoke check on Windows.');
}
// The entry module must finish evaluating before Electron emits app.ready.
// Awaiting whenReady at module scope deadlocks native ESM startup.
void run();

async function run(): Promise<void> {
  let directory: string | undefined;
  let window: BrowserWindow | undefined;
  const watchdog = setTimeout(() => {
    console.error('Windows material smoke check timed out.');
    app.exit(1);
  }, 20000);
  try {
    await app.whenReady();
    // Transpile only the native bridge, keeping its dependency lookup inside this checkout.
    directory = await mkdtemp(join(process.cwd(), 'node_modules', '.haus-material-'));
    const source = await readFile(
      new URL('../src/platform/windows/acrylic.ts', import.meta.url),
      'utf8',
    );
    const compiled = stripTypeScriptTypes(source, { mode: 'strip' });
    const file = join(directory, 'windows-acrylic.js');
    await writeFile(file, compiled);
    const bridge = (await import(pathToFileURL(file).href)) as WindowsAcrylicBridge;
    window = new BrowserWindow({
      show: false,
      frame: false,
      transparent: false,
      backgroundColor: '#00000000',
      webPreferences: { sandbox: true },
    });
    if (bridge.decodeWindowHandle(window.getNativeWindowHandle()) === 0n) {
      throw new Error('Electron did not provide a native HWND.');
    }
    if (!bridge.applyWindowsAcrylicFallback(window, process.getSystemVersion())) {
      throw new Error('The native material path rejected the real window.');
    }
    // Exercise Windows 10's compatibility ABI on an actual HWND, twice to catch repeated FFI type registration.
    for (let i = 0; i < 2; i++) {
      if (!bridge.applyWindowsAcrylicFallback(window, '10.0.19045', undefined, i === 0)) {
        throw new Error('The legacy composition API rejected the real window.');
      }
    }
    console.log(`Windows native material smoke check passed (${process.arch}).`);
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  } finally {
    window?.destroy();
    if (directory) await rm(directory, { recursive: true, force: true });
    clearTimeout(watchdog);
    app.exit(Number(process.exitCode ?? 0));
  }
}
