/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { readFile, mkdtemp, rm, open, realpath, mkdir } from 'node:fs/promises';
import { join, resolve, relative } from 'node:path';
import { canonical, type ReleaseInventory } from '../../packages/core/src/protocol/releases.ts';
import { root } from '../../firmware/nano/tools/sdk.ts';
import { publish } from '../updates/publish.ts';
import { verifyBundle } from '../updates/bundle.ts';
import { digest, type devSigner } from '../updates/trust.ts';
import { collectDeployFiles, parseDeployConfig } from './config.ts';

export function hubInventory(name: string): ReleaseInventory {
  return {
    product: 'hub',
    domain: 'dev',
    channel: 'dev',
    target: {
      board: 'hub-' + name,
      os: 'linux',
      arch: 'portable-js',
      runtime: 'node-26',
      protocol: 1,
    },
    version: '0.0.0',
    sequence: 0,
    epoch: 0,
    schema: 1,
    dependencies: [],
    availableBytes: 1024 ** 3,
    backupBytes: 0,
    recoveryBytes: 0,
    parts: [
      {
        role: 'workspace',
        hardware: 'node-26',
        securityVersion: 0,
        abi: 1,
        requires: [],
        size: 0,
        sha256: '',
      },
    ],
  };
}

// This payload contains the existing workspace file delta, never a Docker image,
// shell installer, native worker or backup of the target's database.
export async function publishHub(opts: {
  names: string[];
  config?: string;
  sequence: number;
  version: string;
  repo: string;
  build: (commands: readonly string[], cwd: string) => void;
  skipBuild: boolean;
  dryRun: boolean;
  sign: () => ReturnType<typeof devSigner>;
}) {
  const config = parseDeployConfig(
    JSON.parse(await readFile(resolve(root, opts.config ?? '.local/deploy-hubs.json'), 'utf8')),
  );
  const targets = opts.names.map((name) => {
    const matches = config.targets.filter((t) => t.name === name && t.enabled);
    if (matches.length !== 1) throw new Error('unknown-or-disabled-target');
    return matches[0];
  });
  for (const mapping of config.mappings) {
    const path = resolve(root, mapping.localDir);
    if (
      !/^(apps\/(hub|web)\/(dist|deploy)|packages\/[a-z0-9-]+(\/dist)?)(\/|$)/.test(
        relative(root, path),
      )
    )
      throw new Error('unsupported-dev-mapping');
  }
  if (opts.dryRun) {
    console.log('Local Hub packaging only', opts.names, config.mappings.length, 'mappings');
    return;
  }
  if (!opts.skipBuild) opts.build(config.buildCommands, root);
  for (const mapping of config.mappings) {
    const path = resolve(root, mapping.localDir);
    if ((await realpath(path)) !== path) throw new Error('unsafe-mapping');
  }
  await mkdir(join(root, '.cache'), { recursive: true });
  const signer = opts.sign();
  for (const target of targets) {
    const spec = hubInventory(target.name);
    const files = await collectDeployFiles(root, config.mappings, target);
    if (!files.length || files.reduce((sum, file) => sum + file.size, 0) > 500 * 1024 ** 2)
      throw new Error('invalid-payload-size');
    const temp = await mkdtemp(join(root, '.cache/haus-hub-'));
    try {
      const source = join(temp, 'workspace.bin');
      const out = await open(source, 'wx', 0o600);
      try {
        for (const file of files) {
          if (
            relative(root, file.absLocalPath).startsWith('..') ||
            (await realpath(file.absLocalPath)) !== file.absLocalPath ||
            !file.relPath.split('/').every((p) => /^[a-zA-Z0-9@_+-][a-zA-Z0-9@_.+-]*$/.test(p))
          )
            throw new Error('unsafe-workspace-path');
          const bytes = await readFile(file.absLocalPath);
          if (bytes.length !== file.size || digest(bytes) !== file.sha256)
            throw new Error('workspace-changed');
          await out.writeFile(
            canonical({ path: file.relPath, bytes: file.size, sha256: file.sha256 }) + '\n',
          );
          await out.writeFile(bytes);
        }
        await out.sync();
      } finally {
        await out.close();
      }
      const path = await publish(
        opts.repo,
        signer,
        spec,
        [
          {
            role: 'workspace',
            hardware: 'node-26',
            securityVersion: 0,
            abi: 1,
            requires: [],
            source,
          },
        ],
        opts.sequence,
        opts.version,
        Date.now(),
        'Hub Dev workspace for ' + target.name,
        { workspace: opts.version, lock: digest(await readFile(join(root, 'pnpm-lock.yaml'))) },
      );
      await verifyBundle(path, signer.cert, spec, Date.now());
      console.log('Verified local Hub payload', target.name, path, 'Activation unavailable');
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  }
}
