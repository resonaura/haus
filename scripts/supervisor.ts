/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import type { TrustDomain } from '../packages/core/src/protocol/releases.ts';
import { readSmall } from './updates/trust.ts';
import { assertSupportedBackend } from './supervisor/types.ts';
import { parseHubServiceUnit, readActivePointer } from './supervisor/workspace.ts';
import { composeHasNoSocketProxy, formatPinnedImageRef } from './supervisor/docker.ts';
export { ProcessServiceController, SystemdServiceController } from './supervisor/controllers.ts';
export { NativeHubSupervisor } from './supervisor/native.ts';
export {
  createExecFileDockerPort,
  DockerComposeSupervisor,
  verifyOciProvenance,
} from './supervisor/docker.ts';
export { RollingClusterUpdater } from './supervisor/cluster.ts';

function usage(): string {
  return [
    'Usage: node scripts/supervisor.ts <command> [options]',
    '',
    'Commands:',
    '  check-backend --backend <systemd|launchd|docker-compose|process> [--domain dev|production]',
    '  verify-unit --file <path>',
    '  verify-compose --file <path> [--repo <repo> --digest sha256:...]',
    '  status --root <dir>',
  ].join('\n');
}

async function main(argv: readonly string[]): Promise<void> {
  const [command, ...rest] = argv;
  if (!command || command === '--help' || command === '-h') {
    console.log(usage());
    return;
  }
  const { values } = parseArgs({
    args: [...rest],
    options: {
      backend: { type: 'string' },
      domain: { type: 'string' },
      file: { type: 'string' },
      root: { type: 'string' },
      repo: { type: 'string' },
      digest: { type: 'string' },
    },
  });

  switch (command) {
    case 'check-backend': {
      const domain: TrustDomain = values.domain === 'production' ? 'production' : 'dev';
      if (!values.backend) throw new Error('missing-backend');
      assertSupportedBackend(values.backend, process.platform, domain);
      console.log(
        JSON.stringify({ ok: true, backend: values.backend, platform: process.platform, domain }),
      );
      return;
    }
    case 'verify-unit': {
      if (!values.file) throw new Error('missing-unit-file');
      const summary = parseHubServiceUnit(readFileSync(resolve(values.file), 'utf8'));
      console.log(JSON.stringify({ ok: true, ...summary }));
      return;
    }
    case 'verify-compose': {
      if (!values.file) throw new Error('missing-compose-file');
      const yaml = readFileSync(resolve(values.file), 'utf8');
      if (!composeHasNoSocketProxy(yaml)) throw new Error('forbidden-docker-socket-proxy');
      const pinned =
        values.repo && values.digest ? formatPinnedImageRef(values.repo, values.digest) : undefined;
      console.log(JSON.stringify({ ok: true, noSocketProxy: true, ...(pinned ? { pinned } : {}) }));
      return;
    }
    case 'status': {
      if (!values.root) throw new Error('missing-root-dir');
      const rootDir = resolve(values.root);
      const stateFile = join(rootDir, 'supervisor.json');
      const state = existsSync(stateFile) ? JSON.parse(readSmall(stateFile, true)) : null;
      const active = await readActivePointer(rootDir).catch(() => undefined);
      console.log(JSON.stringify({ rootDir, active: active ?? null, state }));
      return;
    }
    default:
      throw new Error('unknown-command:' + command);
  }
}

if (import.meta.main) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error instanceof Error ? error.message : 'supervisor-failed');
    process.exitCode = 1;
  });
}
