/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { open } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { canonical, type ReleaseInventory } from '../../packages/core/src/protocol/releases.ts';
import { publish } from '../updates/publish.ts';
import { devSigner, digest } from '../updates/trust.ts';

export async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((res, rej) => {
    server.once('error', rej);
    server.listen(0, '127.0.0.1', () => res());
  });
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  await new Promise<void>((res) => server.close(() => res()));
  return port;
}

export async function writeWorkspaceBundle(opts: {
  readonly scratchDir: string;
  readonly repoDir: string;
  readonly signer: ReturnType<typeof devSigner>;
  readonly spec: ReleaseInventory;
  readonly sequence: number;
  readonly version: string;
  readonly now: number;
  readonly files: ReadonlyArray<{ readonly path: string; readonly content: string }>;
}): Promise<string> {
  const source = join(opts.scratchDir, 'workspace.bin');
  const handle = await open(source, 'wx', 0o600);
  try {
    for (const file of opts.files) {
      const bytes = Buffer.from(file.content, 'utf8');
      await handle.writeFile(
        canonical({ path: file.path, bytes: bytes.length, sha256: digest(bytes) }) + '\n',
      );
      await handle.writeFile(bytes);
    }
    await handle.sync();
  } finally {
    await handle.close();
  }
  return publish(
    opts.repoDir,
    opts.signer,
    opts.spec,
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
    opts.now,
    'Supervised hub release ' + opts.version,
    { workspace: opts.version },
  );
}

export function healthyHubScript(override?: {
  readonly wrongBuildId?: string;
  readonly crash?: boolean;
}): string {
  if (override?.crash) return 'process.exit(1);\n';
  const buildExpr = override?.wrongBuildId
    ? JSON.stringify(override.wrongBuildId)
    : 'process.env.HAUS_BUILD_ID';
  return [
    "import { createServer } from 'node:http';",
    'const server = createServer((req, res) => {',
    "  if (req.url !== '/health') { res.writeHead(404).end(); return; }",
    '  res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({',
    '    status: "ok",',
    '    version: process.env.HAUS_VERSION,',
    `    buildId: ${buildExpr},`,
    '    releaseId: process.env.HAUS_RELEASE_ID,',
    '    entrypointSha256: process.env.HAUS_ENTRYPOINT_SHA256,',
    '    pid: process.pid,',
    '  }));',
    '});',
    'server.listen(Number(process.env.PORT), process.env.HAUS_BIND_ADDRESS || "127.0.0.1");',
    'process.on("SIGTERM", () => server.close(() => process.exit(0)));',
    '',
  ].join('\n');
}
