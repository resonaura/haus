/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/**
 * Starts the debug build on an emulator of a round watch and walks it with a finger and the crown:
 * without a home, and then with one that it remembers and cannot reach.
 *
 *   node apps/watch/e2e/wear.ts <app.apk> <directory for pictures>
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { remembered } from './home.ts';

const [apk, out = 'e2e-results'] = process.argv.slice(2);
if (!apk) throw new Error('Say which APK to start.');
/** The ID of the phone's app, which is what lets the two find each other. */
const APP = 'app.haus.mobile';
mkdirSync(out, { recursive: true });

const adb = (args: readonly string[], input?: string) =>
  execFileSync('adb', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, input });
const shell = (command: string) => adb(['shell', command]);

interface Node {
  readonly label: string;
  readonly pressable: boolean;
  readonly x: number;
  readonly y: number;
}

function nodes(): readonly Node[] {
  let xml = '';
  try {
    // It refuses while something moves, and is asked again.
    shell('uiautomator dump /sdcard/haus.xml');
    xml = shell('cat /sdcard/haus.xml');
  } catch {
    return [];
  }
  return [...xml.matchAll(/<node ([^>]*)>/g)].map(([, source = '']) => {
    const read = (name: string) => new RegExp(` ${name}="([^"]*)"`).exec(` ${source}`)?.[1] ?? '';
    const [left = 0, top = 0, right = 0, bottom = 0] = (read('bounds').match(/\d+/g) ?? []).map(
      Number,
    );
    return {
      label: `${read('text')} ${read('content-desc')}`.trim(),
      pressable: read('clickable') === 'true',
      x: Math.round((left + right) / 2),
      y: Math.round((top + bottom) / 2),
    };
  });
}

function picture(name: string): Buffer {
  const image = execFileSync('adb', ['exec-out', 'screencap', '-p'], { maxBuffer: 1 << 26 });
  writeFileSync(resolve(out, `wear-${name}.png`), image);
  return image;
}

async function find(label: RegExp, seconds = 30): Promise<Node> {
  const end = Date.now() + seconds * 1000;
  let seen: readonly Node[] = [];
  while (Date.now() < end) {
    seen = nodes();
    const found = seen.find((node) => label.test(node.label));
    if (found) return found;
    await sleep(500);
  }
  picture('missing');
  const labels = seen.map((node) => node.label).filter(Boolean);
  throw new Error(
    `Nothing on the watch is called ${label}. In front: ${front()}. There is: ${labels.join(' | ')}`,
  );
}

const tap = ({ x, y }: Node) => shell(`input tap ${x} ${y}`);
const crown = (clicks: number) => shell(`input rotaryencoder scroll --axis SCROLL,${clicks}`);

/** The activity that the person sees. */
const front = () =>
  /ResumedActivity.*? (\S+\/\S+)/.exec(shell('dumpsys activity activities'))?.[1] ?? 'nothing';

/**
 * Starts the app and waits until it stays in front: a watch that has just booted puts its face
 * over what was started before it was ready.
 */
async function start(): Promise<void> {
  shell(`am force-stop ${APP}`);
  for (let attempt = 0; attempt < 6; attempt += 1) {
    shell(`am start -W -n ${APP}/app.haus.watch.MainActivity`);
    let seconds = 0;
    while (seconds < 5 && front().startsWith(`${APP}/`)) {
      await sleep(1_000);
      seconds += 1;
    }
    if (seconds === 5) return;
    console.log(`In front of the app was ${front()}, so it is started again.`);
    await sleep(5_000);
  }
  throw new Error('The app does not stay in front.');
}

/** Turns the crown, down or up, until what is called so has come into view. */
async function turnTo(label: RegExp, clicks: 1 | -1 = -1): Promise<Node> {
  for (let turns = 0; turns < 12; turns += 1) {
    const found = nodes().find((node) => label.test(node.label));
    if (found) return found;
    crown(clicks);
    await sleep(600);
  }
  return find(label, 5);
}

try {
  adb(['install', '-r', apk]);
  shell('input keyevent KEYCODE_WAKEUP');
  // On its charger a watch covers every app with how full it is.
  shell('dumpsys battery unplug');
  shell('settings put system screen_off_timeout 1800000');
  if (!/\bround\b/.test(shell('am get-config'))) throw new Error('This watch is not round.');
  await start();
  await find(/Open Haus on your phone/);
  picture('1-no-home');

  adb(
    ['shell', `run-as ${APP} sh -c 'mkdir -p no_backup && cat > no_backup/glance.json'`],
    remembered(12),
  );
  await start();
  await find(/Reading lamp/);
  // It says how old the picture is and does not pass it off as the home of now.
  await find(/1[2-4] min ago/);
  picture('2-remembered');

  // Nothing can leave the watch, so a tap has nothing to press. What there is to see still opens.
  const lamp = await find(/^Reading lamp$/);
  if (lamp.pressable) throw new Error('A lamp out of reach can be pressed.');
  tap(await find(/More about Reading lamp/));
  await find(/Brightness/);
  // The value is the state of the dial, which a list of what is on the screen leaves out. A turn
  // that changes nothing leaves the picture as it was.
  await sleep(1_500);
  const before = picture('3-dial');
  crown(3);
  await sleep(1_500);
  if (!before.equals(picture('3-dial-turned')))
    throw new Error('The dial of a lamp out of reach turns.');
  shell('input keyevent KEYCODE_BACK');
  await find(/^Reading lamp$/);

  // The crown reaches the end of a round page.
  await turnTo(/cannot be reached/);
  picture('4-end');
  tap(await turnTo(/^Library$/, 1));
  await turnTo(/Shelf light/);
  picture('5-room');
  shell('input keyevent KEYCODE_BACK');
  await find(/^Library$/);

  if (!shell(`pidof ${APP}`).trim()) throw new Error('The app is not running any more.');
  console.log('The app walked on a round watch.');
} finally {
  writeFileSync(resolve(out, 'wear-crash.txt'), adb(['logcat', '-d', '-b', 'crash']));
  writeFileSync(resolve(out, 'wear-log.txt'), adb(['logcat', '-d']));
}
