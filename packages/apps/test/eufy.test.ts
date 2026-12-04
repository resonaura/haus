/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { buildEufyCommand } from '../src/bridges/eufy.js';
it('boots the upstream server in-process using private configuration and forces persistent state onto its App data mount', () => {
  const root = mkdtempSync(join(tmpdir(), 'haus-eufy-config-'));
  try {
    const config = join(root, 'options.json'),
      server = join(root, 'server.mjs'),
      data = join(root, 'state');
    writeFileSync(
      config,
      JSON.stringify({
        username: 'fixture@example.test',
        password: 'fixture-password',
        persistentDir: '/wrong-location',
      }),
      { mode: 0o600 },
    );
    writeFileSync(
      server,
      `import{readFileSync,statSync}from'node:fs';const file=process.argv.at(-1);const config=JSON.parse(readFileSync(file,'utf8'));console.log(JSON.stringify({data:config.persistentDir,credentialsPreserved:config.password==='fixture-password',mode:statSync(file).mode&0o777,host:process.argv[3],port:process.argv[5]}));`,
    );
    const command = buildEufyCommand({ config, data, temporary: root, server });
    expect(command.join(' ')).not.toContain('fixture-password');
    const result = JSON.parse(
      execFileSync(process.execPath, command.slice(1), { encoding: 'utf8' }),
    );
    expect(result).toEqual({
      data,
      credentialsPreserved: true,
      mode: 0o600,
      host: '127.0.0.1',
      port: '3791',
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
