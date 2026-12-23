/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/**
 * Starts the release build on a simulator of a phone or an Apple TV and looks whether it stays up.
 * The pictures are for a person to look at: `simctl` cannot press anything. An Apple Vision Pro gets
 * the same app as an iPad.
 *
 *   node apps/mobile/e2e/apple.ts <Haus.app> <iPhone|Apple TV|Apple Vision Pro> <phone|tv|vision>
 *     <directory for pictures>
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const [app, family = 'iPhone', target = 'phone', out = 'e2e-results'] = process.argv.slice(2);
if (!app) throw new Error('Say which app to start.');
const APP = 'app.haus.mobile';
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
const simulator = Object.values(devices)
  .flat()
  .findLast(({ name }) => name.startsWith(family));
if (!simulator) throw new Error(`There is no simulator of ${family}`);

const { udid } = simulator;
simctl('boot', udid);
simctl('bootstatus', udid, '-b');
simctl('install', udid, app);
const from = Date.now();
const pid = Number(simctl('launch', udid, APP).split(':')[1]);
const startMs = Date.now() - from;
const alive = () => simctl('spawn', udid, 'launchctl', 'list').includes(`UIKitApplication:${APP}`);
for (const [index, wait] of [4_000, 12_000].entries()) {
  await sleep(wait);
  simctl('io', udid, 'screenshot', resolve(out, `${target}-${index + 1}.png`));
  if (!alive()) throw new Error('The app is not running any more.');
}
// The process of a simulator is one of the Mac, so its memory is read as of any other.
const memoryMb = Math.round(
  Number(execFileSync('ps', ['-o', 'rss=', '-p', String(pid)], { encoding: 'utf8' })) / 1024,
);
const report = { target, device: simulator.name, startMs, memoryMb };
writeFileSync(resolve(out, `${target}.json`), `${JSON.stringify(report, null, 2)}\n`);
console.log(report);
simctl('shutdown', udid);
