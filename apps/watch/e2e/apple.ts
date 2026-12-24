/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/**
 * Starts the app on a simulator of an Apple Watch, without a home and then with one that it
 * remembers and cannot reach, and looks whether it stays up. The pictures are for a person to look
 * at: `simctl` cannot press anything and has no crown.
 *
 *   node apps/watch/e2e/apple.ts <HausWatch.app> <directory for pictures>
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { remembered } from './home.ts';

const [app, out = 'e2e-results'] = process.argv.slice(2);
if (!app) throw new Error('Say which app to start.');
const APP = 'app.haus.mobile.watchkitapp';
mkdirSync(out, { recursive: true });

const simctl = (...args: string[]) =>
  execFileSync('xcrun', ['simctl', ...args], { encoding: 'utf8' });

interface Simulator {
  readonly name: string;
  readonly udid: string;
}
const { devices } = JSON.parse(simctl('list', 'devices', 'available', '--json')) as {
  readonly devices: Readonly<Record<string, readonly Simulator[]>>;
};
const watch = Object.values(devices)
  .flat()
  .findLast(({ name }) => name.startsWith('Apple Watch'));
if (!watch) throw new Error('There is no simulator of an Apple Watch.');

const { udid } = watch;
simctl('boot', udid);
simctl('bootstatus', udid, '-b');
simctl('install', udid, app);

/** Two pictures of it, some seconds apart, and it has to be the same process in both. */
async function look(name: string): Promise<void> {
  const pid = simctl('launch', '--terminate-running-process', udid, APP).split(':')[1]?.trim();
  for (const at of [1, 2]) {
    await sleep(8_000);
    simctl('io', udid, 'screenshot', resolve(out, `watchos-${name}-${at}.png`));
    const running = simctl('spawn', udid, 'launchctl', 'list')
      .split('\n')
      .some((line) => line.startsWith(`${pid}\t`) && line.includes(APP));
    if (!running) throw new Error(`The app ended: ${name}, picture ${at}.`);
  }
}

await look('no-home');
simctl('terminate', udid, APP);
const support = join(
  simctl('get_app_container', udid, APP, 'data').trim(),
  'Library/Application Support',
);
mkdirSync(support, { recursive: true });
writeFileSync(join(support, 'glance.json'), remembered(12));
await look('remembered');
console.log(`The app stayed up on ${watch.name}.`);
simctl('shutdown', udid);
