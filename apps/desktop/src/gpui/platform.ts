/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { execFile } from 'node:child_process';
import { readFile, stat } from 'node:fs/promises';
import { basename } from 'node:path';
import { promisify } from 'node:util';
import type { PathPromptOptions } from '@gpuix/react';
import type { PickTextFileFn } from '@haus/ui/components';
import type { HapticPort } from '@haus/ui/controls';
import type { WindowControlsPlacement } from '@haus/ui/tokens';
import { NativeClipboard } from '../platform/clipboard.js';
import { NativeMenuService } from '../platform/menus.js';
import type { ContextMenuItem } from '../shared/native.js';
import { validateExternalUrl } from '../main/validation.js';

export function createNodeTextFilePicker(
  openPaths: NonNullable<GpuiPlatform['openPaths']>,
): PickTextFileFn {
  return async ({ prompt, maxBytes, maxBytesError }) => {
    const selected = await openPaths({
      files: true,
      directories: false,
      multiple: false,
      prompt,
    });
    const filePath = selected?.[0];
    if (!filePath) return null;
    const info = await stat(filePath);
    if (info.size > maxBytes) throw new Error(maxBytesError);
    const text = await readFile(filePath, 'utf8');
    return { name: basename(filePath), text, byteLength: info.size };
  };
}

export interface GpuiPlatform {
  readonly toggleFullscreen?: () => void;
  readonly isFullscreen?: () => boolean;
  readonly windowControls?: WindowControlsPlacement;
  readonly haptics?: HapticPort;
  readonly openExternal?: (url: string, hub: string) => Promise<void>;
  readonly openPaths?: (options?: PathPromptOptions) => Promise<readonly string[] | null>;
  readonly clipboard?: Pick<NativeClipboard, 'readText' | 'writeText'>;
  readonly showContextMenu?: (items: readonly ContextMenuItem[]) => Promise<string | null>;
}

function browserCommand(
  platform: NodeJS.Platform,
  allowedUrl: string,
): { readonly file: string; readonly args: readonly string[] } | undefined {
  if (platform === 'darwin') return { file: '/usr/bin/open', args: [allowedUrl] };
  if (platform === 'linux') return { file: 'xdg-open', args: [allowedUrl] };
  if (platform === 'win32') {
    return { file: 'rundll32.exe', args: ['url.dll,FileProtocolHandler', allowedUrl] };
  }
  return undefined;
}

export async function createGpuiPlatform(background: boolean): Promise<GpuiPlatform> {
  const execFileAsync = promisify(execFile);
  const openExternal = async (url: string, hub: string) => {
    const allowed = validateExternalUrl(url, hub);
    const launch = browserCommand(process.platform, allowed);
    if (!launch) throw new Error('Opening browser links is unavailable on this operating system.');
    try {
      await execFileAsync(launch.file, [...launch.args], { timeout: 10_000, windowsHide: true });
    } catch {
      throw new Error('The system browser could not be opened.');
    }
  };
  const clipboard = new NativeClipboard();
  const menus = new NativeMenuService();
  const showContextMenu = (items: readonly ContextMenuItem[]) => menus.showContextMenu(items);

  void background;
  return { openExternal, clipboard, showContextMenu };
}
