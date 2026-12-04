/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { audioOutputName } from './pipeline/assets.js';

async function sha256File(filePath: string): Promise<string> {
  return createHash('sha256')
    .update(await readFile(filePath))
    .digest('hex');
}

async function runCmd(cmd: string, args: readonly string[]): Promise<void> {
  await new Promise<void>((ready, reject) => {
    const child = spawn(cmd, [...args], { stdio: 'inherit', shell: false });
    child.once('error', reject);
    child.once('close', (code) =>
      code === 0 ? ready() : reject(new Error(`${cmd} failed with exit code ${code ?? 1}.`)),
    );
  });
}

async function run(args: readonly string[]): Promise<void> {
  await runCmd('cmake', args);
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
    ...(process.platform === 'darwin' ? ['-DCMAKE_OSX_ARCHITECTURES=x86_64;arm64'] : []),
  ]);
  const targets =
    process.platform === 'darwin' ? ['haus-media-output', 'HausAudio'] : ['haus-media-output'];
  await run(['--build', build, '--config', 'Release', '--target', ...targets, '--parallel', '2']);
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
    if (process.platform === 'darwin') {
      const driverSrc = join(build, 'HausAudio.driver');
      const driverPartial = join(directory, `HausAudio.driver.${process.pid}.partial`);
      const driverDest = join(directory, 'HausAudio.driver');
      try {
        await stat(driverSrc);
        await rm(driverPartial, { recursive: true, force: true });
        await cp(driverSrc, driverPartial, { recursive: true });
        const signId = process.env.HAUS_CODESIGN_IDENTITY?.trim() || '-';
        await runCmd('codesign', ['--force', '--deep', '--sign', signId, driverPartial]);
        await runCmd('codesign', ['--verify', '--deep', '--strict', driverPartial]);
        await rm(driverDest, { recursive: true, force: true });
        await rename(driverPartial, driverDest);
        const manifest = {
          schemaVersion: 1,
          platform: 'darwin',
          architectures: ['x86_64', 'arm64'],
          signingMode: signId === '-' ? 'ad-hoc-dev' : 'developer-id',
          driverBundle: 'HausAudio.driver',
          driverBinarySha256: await sha256File(join(driverDest, 'Contents', 'MacOS', 'HausAudio')),
          driverPlistSha256: await sha256File(join(driverDest, 'Contents', 'Info.plist')),
          audioHelperSha256: await sha256File(join(directory, audioOutputName)),
        };
        await writeFile(
          join(directory, 'driver-manifest.json'),
          `${JSON.stringify(manifest, null, 2)}\n`,
          'utf8',
        );
      } finally {
        await rm(driverPartial, { recursive: true, force: true });
      }
    }
    await cp(join(build, '_deps/miniaudio-src/LICENSE'), join(directory, 'miniaudio-MIT-0.txt'));
  }
  return binary;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await stageAudioOutput(process.argv[2] && resolve(process.argv[2]));
}
