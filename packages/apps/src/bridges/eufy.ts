/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/** Fixed upstream-image entrypoint; configuration stays in private files, never argv or env. */
export function buildEufyCommand(
  paths: {
    readonly config?: string;
    readonly data?: string;
    readonly temporary?: string;
    readonly server?: string;
  } = {},
): readonly string[] {
  const config = paths.config ?? '/haus-config/options.json';
  const data = paths.data ?? '/data';
  const temporary = paths.temporary ?? '/dev/shm';
  const server = paths.server ?? '/usr/src/app/dist/bin/server.js';
  // The upstream client defaults persistentDir into node_modules unless explicitly configured.
  // This bootstrap executes inside the third-party Node image and imports its server in-process.
  const script = `
import {readFileSync,writeFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {pathToFileURL} from 'node:url';
const config=JSON.parse(readFileSync(${JSON.stringify(config)},'utf8'));
if(!config||typeof config!=='object'||Array.isArray(config))throw Error('invalid_eufy_configuration');
const file=join(${JSON.stringify(temporary)},'haus-eufy-'+randomUUID()+'.json');
writeFileSync(file,JSON.stringify({...config,persistentDir:${JSON.stringify(data)}}),{mode:0o600,flag:'wx'});
process.once('exit',()=>rmSync(file,{force:true}));
process.argv=[process.execPath,${JSON.stringify(server)},'--host','127.0.0.1','--port','3791','--config',file];
await import(pathToFileURL(${JSON.stringify(server)}).href);
`.trim();
  return ['node', '--input-type=module', '-e', script];
}
