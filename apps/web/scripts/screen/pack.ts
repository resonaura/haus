/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/**
 * Puts the folders for LG and Samsung TVs together and checks them, once from `dist/tv` and once from
 * `dist/tv-old` for TVs before 2022. Nothing is signed:
 * the tools of the makers turn a folder into an .ipk or a .wgt.
 */
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { BUDGET, checkSize, checkTizen, checkWebos, OLD_BUDGET } from './check.ts';

const web = resolve(import.meta.dirname, '../..');
const MANIFESTS = { webos: 'appinfo.json', tizen: 'config.xml' } as const;
/** The first Tizen of a build. LG has no such field, and the store asks for the versions instead. */
const BUILDS = [
  { page: 'tv', suffix: '', tizen: '6.5', budget: BUDGET },
  { page: 'tv-old', suffix: '-old', tizen: '2.3', budget: OLD_BUDGET },
] as const;

const root: unknown = JSON.parse(await readFile(join(web, '../../package.json'), 'utf8'));
const version = String(Reflect.get(Object(root), 'version'));

const errors: string[] = [];
for (const { page, suffix, tizen, budget } of BUILDS)
  for (const [platform, manifest] of Object.entries(MANIFESTS)) {
    const name = platform + suffix;
    const folder = join(web, 'dist/screen', name);
    await rm(folder, { recursive: true, force: true });
    await mkdir(folder, { recursive: true });
    await cp(join(web, 'dist', page), folder, { recursive: true });
    await cp(join(web, 'public/images'), join(folder, 'images'), { recursive: true });
    await cp(join(web, 'screen', platform), folder, { recursive: true });
    const path = join(folder, manifest);
    const text = (await readFile(path, 'utf8'))
      .replace('0.0.0', version)
      .replace('required_version="6.5"', `required_version="${tizen}"`);
    await writeFile(path, text);
    console.log(`${name}: ${folder}`);
    const found =
      platform === 'webos'
        ? await checkWebos(folder, version)
        : await checkTizen(folder, version, tizen);
    errors.push(
      ...[...found, ...(await checkSize(folder, budget))].map((error) => `${name}: ${error}`),
    );
  }
for (const error of errors) console.error(error);
console.log(errors.length ? 'FAIL' : 'PASS');
process.exitCode = errors.length ? 1 : 0;
