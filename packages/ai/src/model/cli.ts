/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ModelInstaller } from './download.js';

const MODELS = [
  { manifest: 'model.json', output: 'model.onnx' },
  { manifest: 'face-detect.json', output: 'face-detect.onnx' },
  { manifest: 'face-rec.json', output: 'face-rec.onnx' },
] as const;

async function sha256File(filePath: string): Promise<string | undefined> {
  try {
    const info = await stat(filePath);
    if (!info.isFile() || info.size === 0) return undefined;
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(filePath)) {
      hash.update(chunk);
    }
    return hash.digest('hex');
  } catch {
    return undefined;
  }
}

if (process.argv.length > 3) {
  throw Error('Usage: pnpm --filter @haus/ai model [target-dir]');
}

const visionDir = fileURLToPath(new URL('../../vision', import.meta.url));
const targetDir =
  process.argv[2]?.trim() || process.env.HAUS_VISION_MODELS_DIR?.trim() || visionDir;
await mkdir(targetDir, { recursive: true });

const installer = new ModelInstaller();
for (const entry of MODELS) {
  const raw = JSON.parse(await readFile(join(visionDir, entry.manifest), 'utf8')) as {
    sha256?: string;
  };
  const outputPath = join(targetDir, entry.output);
  if (raw.sha256 && (await sha256File(outputPath)) === raw.sha256) {
    console.log(`[ai:model] verified ${outputPath}`);
    continue;
  }
  console.log(`[ai:model] installing ${entry.output} -> ${outputPath}`);
  await installer.install(raw, outputPath);
}
