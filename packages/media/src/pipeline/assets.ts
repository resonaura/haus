/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const audioOutputName =
  process.platform === 'win32' ? 'haus-media-output.exe' : 'haus-media-output';
export function audioOutputPath(camera: string): string {
  const resources =
    'resourcesPath' in process && typeof process.resourcesPath === 'string'
      ? process.resourcesPath
      : undefined;
  const development = fileURLToPath(
    new URL(`../../../../.cache/media-audio/${process.platform}-${process.arch}/`, import.meta.url),
  );
  const candidates = [
    resources && join(resources, 'media', audioOutputName),
    join(dirname(process.execPath), audioOutputName),
    dirname(camera) !== '.' && join(dirname(camera), audioOutputName),
    join(development, audioOutputName),
    join(development, 'Release', audioOutputName),
  ];
  return (
    candidates.find((path): path is string => typeof path === 'string' && available(path)) ??
    audioOutputName
  );
}

function available(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch (error) {
    if (
      error instanceof Error &&
      'code' in error &&
      ['ENOENT', 'ENOTDIR', 'EACCES'].includes(String(error.code))
    )
      return false;
    throw error;
  }
}
