/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/**
 * Puts the folders for LG and Samsung TVs together from `dist/tv` and checks them. Nothing is signed:
 * the tools of the makers turn a folder into an .ipk or a .wgt.
 */
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { checkSize, checkTizen, checkWebos } from './check.ts';

const web = resolve(import.meta.dirname, '../..');
const MANIFESTS = { webos: 'appinfo.json', tizen: 'config.xml' } as const;

const root: unknown = JSON.parse(await readFile(join(web, '../../package.json'), 'utf8'));
const version = String(Reflect.get(Object(root), 'version'));

const errors: string[] = [];
for (const [platform, manifest] of Object.entries(MANIFESTS)) {
  const folder = join(web, 'dist/screen', platform);
  await rm(folder, { recursive: true, force: true });
  await mkdir(folder, { recursive: true });
  await cp(join(web, 'dist/tv'), folder, { recursive: true });
  await cp(join(web, 'public/images'), join(folder, 'images'), { recursive: true });
  await cp(join(web, 'screen', platform), folder, { recursive: true });
  const path = join(folder, manifest);
  await writeFile(path, (await readFile(path, 'utf8')).replace('0.0.0', version));
  console.log(`${platform}: ${folder}`);
  const check = platform === 'webos' ? checkWebos : checkTizen;
  errors.push(
    ...[...(await check(folder, version)), ...(await checkSize(folder))].map(
      (error) => `${platform}: ${error}`,
    ),
  );
}
for (const error of errors) console.error(error);
console.log(errors.length ? 'FAIL' : 'PASS');
process.exitCode = errors.length ? 1 : 0;
