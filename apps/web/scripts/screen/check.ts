/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { existsSync } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

/** What a TV may have to load and read. A slow TV reads about a megabyte of script in a second. */
export const BUDGET = { scriptBytes: 3_000_000, scriptGzipBytes: 900_000, packageBytes: 6_000_000 };

/** With all that older browsers lack, in the words of 2009. */
export const OLD_BUDGET: typeof BUDGET = {
  scriptBytes: 4_000_000,
  scriptGzipBytes: 1_200_000,
  packageBytes: 7_000_000,
};

type Fields = Readonly<Record<string, unknown>>;

async function pngSize(path: string): Promise<string> {
  const bytes = await readFile(path);
  if (bytes.toString('latin1', 1, 4) !== 'PNG') return 'not a PNG';
  return `${bytes.readUInt32BE(16)}x${bytes.readUInt32BE(20)}`;
}

/** A page of a package is a file: no modules, nothing from elsewhere, and all of it is there. */
async function checkPage(folder: string, page: string): Promise<string[]> {
  const path = join(folder, page);
  if (!existsSync(path)) return [`${page} is missing`];
  const html = await readFile(path, 'utf8');
  const errors: string[] = [];
  if (/type="module"|crossorigin/.test(html))
    errors.push(`${page} has a module, which a file cannot load`);
  for (const [, link = ''] of html.matchAll(/(?:src|href)="([^"]+)"/g)) {
    if (/^(\w+:|\/)/.test(link)) errors.push(`${page} loads ${link}, which is not in the package`);
    else if (!existsSync(join(folder, link)))
      errors.push(`${page} loads ${link}, which is missing`);
    else if (
      link.endsWith('.js') &&
      /:(where|is|has)\([^{}`;]*\{/.test(await readFile(join(folder, link), 'utf8'))
    )
      errors.push(`${link} has a selector that Chromium 85 does not know, and drops its rule`);
  }
  return errors;
}

/** The rules of https://webostv.developer.lge.com/develop/references/appinfo-json. */
export async function checkWebos(folder: string, version: string): Promise<string[]> {
  const info: Fields = JSON.parse(await readFile(join(folder, 'appinfo.json'), 'utf8'));
  const errors: string[] = [];
  const id = String(info.id);
  if (!/^[a-z0-9][a-z0-9.-]+$/.test(id) || /^com\.(palm|webos|lge|palmdts)\b/.test(id))
    errors.push(`appinfo.json: ${id} cannot be an id`);
  if (info.type !== 'web') errors.push('appinfo.json: type must be web');
  if (info.version !== version || !/^\d{1,9}(\.\d{1,9}){2}$/.test(version))
    errors.push(`appinfo.json: version is ${String(info.version)} and not ${version}`);
  if (!info.title) errors.push('appinfo.json: title is missing');
  if (String(info.appDescription).length > 60)
    errors.push('appinfo.json: appDescription is over 60 signs');
  if (info.disableBackHistoryAPI !== true)
    errors.push('appinfo.json: without disableBackHistoryAPI the app never hears of Back');
  for (const [field, size] of [
    ['icon', '80x80'],
    ['largeIcon', '130x130'],
  ] as const) {
    const found = await pngSize(join(folder, String(info[field]))).catch(() => 'missing');
    if (found !== size) errors.push(`appinfo.json: ${field} is ${found} and not ${size}`);
  }
  return [...errors, ...(await checkPage(folder, String(info.main)))];
}

/** What a Samsung TV reads of config.xml. That it is good XML is checked by xmllint in CI. */
export async function checkTizen(
  folder: string,
  version: string,
  first = '6.5',
): Promise<string[]> {
  const xml = await readFile(join(folder, 'config.xml'), 'utf8');
  const read = (pattern: RegExp) => pattern.exec(xml)?.[1] ?? '';
  const errors: string[] = [];
  const need = (holds: boolean, message: string) => {
    if (!holds) errors.push(`config.xml: ${message}`);
  };
  const app = read(/<tizen:application id="([^"]+)"/);
  const owner = read(/ package="([^"]+)"/);
  need(/^[A-Za-z0-9]{10}$/.test(owner), `${owner} must be ten letters or digits`);
  need(app.startsWith(`${owner}.`), `${app} must begin with its package`);
  need(read(/ id="http[^>]* version="([^"]+)"/) === version, `version is not ${version}`);
  need(read(/required_version="([^"]+)"/) === first, `required_version must be ${first}`);
  need(read(/<tizen:profile name="([^"]+)"/) === 'tv-samsung', 'the profile must be tv-samsung');
  need(/<access origin="\*"/.test(xml), 'without access no hub can be asked');
  need(/<tizen:allow-navigation>/.test(xml), 'without allow-navigation no page of a hub opens');
  need(
    xml.includes('http://tizen.org/privilege/internet'),
    'the right to use the network is missing',
  );
  const icon = await pngSize(join(folder, read(/<icon src="([^"]+)"/))).catch(() => 'missing');
  need(icon === '512x512', `the icon is ${icon}`);
  return [...errors, ...(await checkPage(folder, read(/<content src="([^"]+)"/)))];
}

/** Sizes, and that nothing came along that does not belong there. */
export async function checkSize(folder: string, budget = BUDGET): Promise<string[]> {
  const errors: string[] = [];
  let whole = 0;
  let script = 0;
  let packed = 0;
  for (const entry of await readdir(folder, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const bytes = await readFile(join(entry.parentPath, entry.name));
    whole += bytes.length;
    if (/\.(map|tsx?|env)$|^\./.test(entry.name))
      errors.push(`${entry.name} does not belong in a package`);
    if (!entry.name.endsWith('.js')) continue;
    script += bytes.length;
    packed += gzipSync(bytes).length;
  }
  const over = (name: string, size: number, most: number) => {
    console.log(`  ${name}: ${size} of ${most} bytes`);
    if (size > most) errors.push(`${name} is ${size} bytes, over ${most}`);
  };
  over('script', script, budget.scriptBytes);
  over('script, gzip', packed, budget.scriptGzipBytes);
  over('package', whole, budget.packageBytes);
  return errors;
}
