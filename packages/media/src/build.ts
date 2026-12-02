/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { spawn } from 'node:child_process';
import { cp, mkdir, rename, rm, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { audioOutputName } from './pipeline/assets.js';

async function run(args: readonly string[]): Promise<void> {
  await new Promise<void>((ready, reject) => {
    const child = spawn('cmake', [...args], { stdio: 'inherit', shell: false });
    child.once('error', reject);
    child.once('close', (code) =>
      code === 0 ? ready() : reject(new Error('Native audio output build failed.')),
    );
  });
}

/** Desktop build composition stages a matching executable and its complete upstream license. */
export async function stageAudioOutput(directory?: string): Promise<string> {
  const source = fileURLToPath(new URL('../native/', import.meta.url));
  const build = fileURLToPath(
    new URL(`../../../.cache/media-audio/${process.platform}-${process.arch}/`, import.meta.url),
  );
  await run([
    '-S',
    source,
    '-B',
    build,
    '-DHAUS_BUILD_CAMERA_ENGINE=OFF',
    '-DBUILD_TESTING=OFF',
    '-DCMAKE_BUILD_TYPE=Release',
  ]);
  await run([
    '--build',
    build,
    '--config',
    'Release',
    '--target',
    'haus-media-output',
    '--parallel',
    '2',
  ]);
  const candidates = [join(build, audioOutputName), join(build, 'Release', audioOutputName)];
  let binary: string | undefined;
  for (const path of candidates) {
    try {
      if ((await stat(path)).isFile()) {
        binary = path;
        break;
      }
    } catch (error) {
      if (!(error instanceof Error) || !('code' in error) || error.code !== 'ENOENT') throw error;
    }
  }
  if (!binary) throw new Error('Native audio output was not produced.');
  if (directory) {
    await mkdir(directory, { recursive: true });
    const staged = join(directory, `${audioOutputName}.${process.pid}.partial`);
    try {
      await cp(binary, staged);
      await rename(staged, join(directory, audioOutputName));
    } finally {
      await rm(staged, { force: true });
    }
    await cp(join(build, '_deps/miniaudio-src/LICENSE'), join(directory, 'miniaudio-MIT-0.txt'));
  }
  return binary;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await stageAudioOutput(process.argv[2] && resolve(process.argv[2]));
}
