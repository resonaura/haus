/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/**
 * Starts the release build on a running emulator, opens the demo home and walks it: with a finger
 * on a phone, with the arrows of a remote on a TV. For a headset the emulator is a window of the size
 * of a panel, which is resized: that shows the pages, and nothing of Horizon OS. Nothing here talks
 * to a hub.
 *
 *   node apps/mobile/e2e/android.ts <app.apk> <phone|tv|quest> <directory for pictures>
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const [apk, target = 'phone', out = 'e2e-results'] = process.argv.slice(2);
if (!apk) throw new Error('Say which APK to start.');
const APP = 'app.haus.mobile';
const tv = target === 'tv';
const quest = target === 'quest';
const DPAD_CENTER = 23;
mkdirSync(out, { recursive: true });

const adb = (...args: string[]) =>
  execFileSync('adb', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
const shell = (command: string) => adb('shell', command);

interface Node {
  readonly label: string;
  readonly focused: boolean;
  readonly enabled: boolean;
  readonly x: number;
  readonly y: number;
}

/** What a screen reader would find, which is all that this test looks at. */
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
      focused: read('focused') === 'true',
      enabled: read('enabled') === 'true',
      x: (left + right) / 2,
      y: (top + bottom) / 2,
    };
  });
}

async function find(label: RegExp, seconds = 60, ready = false): Promise<Node> {
  const end = Date.now() + seconds * 1000;
  while (Date.now() < end) {
    const found = nodes().find((node) => label.test(node.label) && (node.enabled || !ready));
    if (found) return found;
    await sleep(500);
  }
  picture('missing');
  throw new Error(`Nothing on the screen is called ${label}. In front is ${front()}`);
}

function picture(name: string): void {
  const file = resolve(out, `${target}-${name}.png`);
  writeFileSync(file, execFileSync('adb', ['exec-out', 'screencap', '-p'], { maxBuffer: 1 << 26 }));
}

/** The window that has the screen: when it is not the app, the app has ended or was covered. */
function front(): string {
  return /mCurrentFocus=.*/.exec(shell('dumpsys window'))?.[0] ?? 'nothing';
}

/** What the device has written down. It is kept however the walk ends, and says which it was. */
function logs(): string {
  const crash = adb('logcat', '-d', '-b', 'crash');
  writeFileSync(resolve(out, `${target}-crash.txt`), crash);
  writeFileSync(resolve(out, `${target}-log.txt`), adb('logcat', '-d'));
  return crash;
}

/** Pushes the page up with a finger until what is called so has come into view. */
async function scrollTo(label: RegExp): Promise<void> {
  const [width = 0, height = 0] = (shell('wm size').match(/\d+/g) ?? []).map(Number);
  const x = Math.round(width / 2);
  for (let swipes = 0; swipes < 8; swipes += 1) {
    if (nodes().some((node) => label.test(node.label))) return;
    shell(`input swipe ${x} ${Math.round(height * 0.7)} ${x} ${Math.round(height * 0.35)} 400`);
    await sleep(800);
  }
  await find(label, 5);
}

const key = async (name: string) => {
  shell(`input keyevent KEYCODE_${name}`);
  await sleep(400);
};
/** Keeps a key down for that long. What `input` calls a long press is over before the app counts. */
const hold = async (code: number, ms: number) => {
  const script = [
    'type= raw events',
    'count= 3',
    'speed= 1.0',
    'start data >>',
    `DispatchKey(0,0,0,${code},0,0,0,0)`,
    `UserWait(${ms})`,
    `DispatchKey(0,0,1,${code},0,0,0,0)`,
  ];
  const file = '/data/local/tmp/haus-hold.txt';
  shell(`printf '%s\\n' ${script.map((line) => `'${line}'`).join(' ')} > ${file}`);
  shell(`monkey -f ${file} 1`);
  await sleep(400);
};
const focus = () => nodes().find((node) => node.focused && node.label)?.label ?? '';

/** Presses what is called so: a finger goes there at once, a remote has to walk. */
async function open(label: RegExp): Promise<void> {
  const node = await find(label, 60, true);
  if (!tv) {
    shell(`input tap ${Math.round(node.x)} ${Math.round(node.y)}`);
    return;
  }
  for (const step of ['', 'DPAD_DOWN', 'DPAD_RIGHT', 'DPAD_RIGHT', 'DPAD_DOWN', 'DPAD_LEFT']) {
    if (step) await key(step);
    if (label.test(focus())) return key('DPAD_CENTER');
  }
  picture('unreachable');
  throw new Error(`The remote does not reach ${label}. The focus is on "${focus()}".`);
}

const PANEL_DENSITY = 2;
/** Gives the window the size of a panel, in density-independent pixels. */
async function resize(width: number, height: number): Promise<void> {
  shell(`wm size ${width * PANEL_DENSITY}x${height * PANEL_DENSITY}`);
  await sleep(3000);
}

/** The sizes that Horizon OS allows, and the way back that hands have there. */
async function walkPanel(): Promise<void> {
  const before = shell(`pidof ${APP}`).trim();
  await open(/^Lights/);
  await open(/^Back$/);
  await find(/Welcome home/);
  await open(/^Lights/);
  await find(/^Back$/);
  await key('BACK');
  await find(/Welcome home/);
  // Only the menu at the side leads to the remotes at once, and only the bar below says "More".
  for (const [width, height, menu] of [
    [800, 500, /^Remotes/],
    [360, 500, /^More$/],
    [1600, 960, /^Remotes/],
    [1024, 640, /^Remotes/],
  ] as const) {
    await resize(width, height);
    await find(menu);
    picture(`${width}x${height}`);
    // The page is still the home that was opened: a new start would ask which home to open.
    await find(/Welcome home/);
    if (shell(`pidof ${APP}`).trim() !== before)
      throw new Error(`The app started anew at ${width}x${height}.`);
  }
}

/** Opens an address as another app would. */
const visit = (link: string) =>
  shell(`am start -W -a android.intent.action.VIEW -d '${link}' ${APP}`);

/** A link opens a page of the home that is open. What is not a page changes nothing. */
async function walkLinks(): Promise<void> {
  const before = shell(`pidof ${APP}`).trim();
  const page = /^Remotes$/;
  if (nodes().some((node) => page.test(node.label)))
    throw new Error('The page of the link is on the screen before the link was opened.');
  visit('haus://remotes');
  await find(page);
  picture('link');
  visit('haus://unlock/front_door');
  await sleep(2000);
  await find(page, 5);
  await key('BACK');
  await find(/Welcome home/);
  if (shell(`pidof ${APP}`).trim() !== before) throw new Error('The app started anew for a link.');
  // A link may also be what starts the app.
  shell(`am force-stop ${APP}`);
  visit('haus://remotes');
  await find(/Explore (a )?demo home/i, 60);
}

if (quest) {
  shell(`wm density ${160 * PANEL_DENSITY}`);
  await resize(1024, 640);
}
adb('install', '-r', apk);
adb('logcat', '-c');
const start = shell(`am start -W -n ${APP}/.MainActivity`);
const report: Record<string, unknown> = {
  target,
  device: shell('getprop ro.product.model').trim(),
  android: shell('getprop ro.build.version.release').trim(),
  startMs: Number(/TotalTime: (\d+)/.exec(start)?.[1]),
};
async function walk(): Promise<void> {
  await find(/Explore (a )?demo home/i, 120);
  picture('welcome');
  await open(/Explore (a )?demo home/i);
  if (tv) await find(/Corner lamp/);
  else {
    await find(/Welcome home/);
    picture('home');
    if (quest) return walkPanel();
    await scrollTo(/Corner lamp/);
  }
  picture('devices');

  if (target === 'phone') await walkLinks();
  if (tv) {
    const walked = [focus()];
    for (const step of ['DPAD_RIGHT', 'DPAD_DOWN', 'DPAD_LEFT', 'DPAD_UP']) {
      await key(step);
      walked.push(focus());
    }
    report['walked'] = walked;
    if (walked.some((label) => !label))
      throw new Error(`The focus got lost: ${walked.join(' > ')}`);
    if (walked[0] !== walked[4])
      throw new Error(`A round does not come back: ${walked.join(' > ')}`);
    await hold(DPAD_CENTER, 900);
    await find(/^Close/);
    picture('panel');
    await key('BACK');
    if (focus() !== walked[4]) throw new Error(`Back left the focus on "${focus()}"`);
  }
}

await walk().catch((error: unknown) => {
  const crash = logs();
  if (crash.includes(APP)) console.error(crash);
  throw error;
});

report['memoryMb'] = Math.round(
  Number(/TOTAL(?: PSS:)?\s+(\d+)/.exec(shell(`dumpsys meminfo ${APP}`))?.[1]) / 1024,
);
report['frames'] = shell(`dumpsys gfxinfo ${APP}`)
  .split('\n')
  .filter((line) => /Total frames|Janky frames|percentile/.test(line))
  .map((line) => line.trim());
const crash = logs();
writeFileSync(resolve(out, `${target}.json`), `${JSON.stringify(report, null, 2)}\n`);
console.log(report);
if (crash.includes(APP)) throw new Error('The app crashed. See the log of crashes.');
