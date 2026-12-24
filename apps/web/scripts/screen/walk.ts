/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/**
 * Uses the TV page as somebody with a remote or a controller does, in a real browser. The browser
 * is the first argument, so the same walk runs in the oldest engine of a TV and in today's. It
 * shows that the page works in that engine, and not that it works on a TV.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Browser, FIRST_HEADLESS, wait, type Screen } from './browser.ts';
import { Phantom } from './phantom.ts';
import { openStandIn, PHONE_CODE } from './hub.ts';
import { FAKE_PAD, User } from './user.ts';

/** Script memory after everything was opened once. LG and Samsung close an app that takes too much. */
const HEAP_BUDGET = 32 * 1024 * 1024;

const web = resolve(import.meta.dirname, '../..');
const [path = '', name = 'browser', page = 'tv'] = process.argv.slice(2);
if (!path) throw new Error('Usage: walk.ts <browser> [folder for pictures] [tv or tv-old]');
const pictures = join(web, 'dist/screen/pictures', name);
await mkdir(pictures, { recursive: true });

const AGENTS = {
  webos:
    'Mozilla/5.0 (Web0S; Linux/SmartTV) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/87.0.4280.88 Safari/537.36 WebAppManager',
  tizen:
    'Mozilla/5.0 (SMART-TV; LINUX; Tizen 6.5) AppleWebKit/537.36 (KHTML, like Gecko) 85.0.4183.93/6.5 TV Safari/537.36',
  xbox: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; Xbox; Xbox One) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36 Edg/140.0.0.0',
} as const;

function same(what: string, found: unknown, wanted: unknown): void {
  if (JSON.stringify(found) !== JSON.stringify(wanted))
    throw new Error(`${what}: ${JSON.stringify(found)} and not ${JSON.stringify(wanted)}`);
}

const launch = (height: number, agent: string, before = ''): Promise<Screen> =>
  /phantomjs/.test(path)
    ? Phantom.launch(path, 1920, height, agent, before)
    : Browser.launch(path, 1920, height, agent, before);

/** Edge on an Xbox keeps a part of the screen for itself. */
const begin = (platform: keyof typeof AGENTS, before = ''): Promise<Screen> =>
  launch(platform === 'xbox' ? 880 : 1080, AGENTS[platform], before);

/** The folders for older TVs have a name of their own. */
const suffix = page.replace(/^tv/, '');
const packaged = (platform: string) =>
  pathToFileURL(join(web, 'dist/screen', platform + suffix, 'index.html')).href;

/** A page that is there for a script and not for the eye makes a small picture. */
async function keep(browser: Screen, name: string): Promise<void> {
  const picture = await browser.picture();
  await writeFile(join(pictures, `${name}.png`), picture);
  if (picture.length < 30_000)
    throw new Error(`There is little to see in ${name}.png: ${picture.length} bytes.`);
}

/** What a failed walk leaves to look at. */
async function tell(browser: Screen, name: string, error: unknown): Promise<void> {
  const last = await browser.picture().catch(() => undefined);
  if (last) await writeFile(join(pictures, `${name}-failed.png`), last);
  const complaints = `complaints: ${(await browser.complaints().catch(() => [])).join('; ')}`;
  console.error(`  ${complaints}`);
  await writeFile(join(pictures, `${name}-failed.txt`), `${String(error)}\n${complaints}\n`);
}

/** From the package to the hub, up to its door, and back out of the app. */
async function comingIn(platform: 'webos' | 'tizen'): Promise<void> {
  const hub = await openStandIn(join(web, 'dist'));
  // Samsung closes an app with a function of the TV, and only for a page of the package.
  const browser = await begin(
    platform,
    platform === 'tizen'
      ? `if (location.protocol === 'file:') window.tizen = { application: { getCurrentApplication: function () { return { exit: function () { document.title = 'closed'; } }; } } };`
      : `window.close = function () { document.title = 'closed'; };`,
  );
  try {
    const user = new User(browser, 'remote', platform === 'webos' ? 461 : 10009);
    await browser.open(packaged(platform));
    await user.sees('Connect your home');
    await user.looksRight();
    await user.choose('tv-address');
    for (const sign of hub.address) await user.choose(`tv-key-${sign}`);
    await user.choose('tv-address-connect');
    await user.sees('Our home');
    same('page', await browser.text('location.pathname'), `/${page}/index.html`);
    await user.choose('tv-server-here');
    await user.sees('Let this TV into Our home');
    await user.looksRight();
    await keep(browser, `${platform}-code`);
    for (const sign of PHONE_CODE) await user.choose(`tv-key-${sign}`);
    await user.sees('did not match');
    const tv = platform === 'webos' ? 'Haus on an LG TV' : 'Haus on a Samsung TV';
    same('pairing', hub.attempts, [{ code: PHONE_CODE, name: tv }]);

    // Back leaves the code first, then the page, and the package asks before it closes the app.
    await user.choose('tv-server-here');
    await user.sees('Let this TV into Our home');
    await user.press('back');
    await user.seesItem('tv-server-here');
    await user.press('back');
    await user.sees('Leave Haus?');
    await user.hasFocus('tv-leave-stay');
    await user.press('select');
    await user.sees('Our home');
    await user.press('back');
    await user.sees('Leave Haus?');
    await user.choose('tv-leave-exit');
    await user.until('the end of the app', "document.title === 'closed'");
    same('complaints', await browser.complaints(), []);
  } catch (error) {
    // Temporary: what an old WebKit says about the way to the hub.
    console.error(
      await browser
        .text(
          `(function () { var ask = new XMLHttpRequest(); try { ask.open('GET', '${hub.origin}/health', false); ask.send(); return ask.status + ' ' + ask.responseText; } catch (error) { return String(error); } })()`,
        )
        .catch(String),
    );
    await tell(browser, platform, error);
    throw error;
  } finally {
    await browser.close();
    hub.close();
  }
}

/** Every page of the demo home, a lamp, a door that asks, and how much memory it all took. */
async function atHome(hand: 'remote' | 'pad'): Promise<void> {
  const fromPackage = hand === 'remote';
  const hub = await openStandIn(join(web, 'dist'));
  const browser = await begin(hand === 'pad' ? 'xbox' : 'webos', hand === 'pad' ? FAKE_PAD : '');
  try {
    const user = new User(browser, hand, 461);
    await browser.open(fromPackage ? packaged('webos') : `${hub.origin}/${page}/index.html`);
    await user.seesItem('tv-demo');
    // A button of the first moment was meant for the page before, and the app ignores it.
    await wait(600);
    await user.choose('tv-demo');
    await user.seesItem('tv-tab-home');
    await user.isSafe();
    await user.looksRight();
    const picture = (of: string) => keep(browser, `${hand}-${of}`);
    await wait(300);
    await picture('home');

    await user.walkTo('tv-tab-rooms');
    await user.isSafe();
    await user.choose('tv-room-living_room');
    await user.walkTo('tv-device-light.corner_lamp');
    await user.isSafe();
    const lamp = () =>
      browser.text("document.getElementById('tv-device-light.corner_lamp').innerText");
    const before = await lamp();
    await user.press('select');
    await wait(300);
    if ((await lamp()) === before) throw new Error(`The lamp did not change: ${before}`);
    await user.hold();
    await user.seesItem('tv-control-toggle');
    await user.choose('tv-control-brightness-more');
    await user.isSafe();
    await wait(300);
    await picture('lamp');
    await user.looksRight();
    await user.press('back');
    await user.hasFocus('tv-device-light.corner_lamp');
    await user.press('back');
    await user.hasFocus('tv-room-living_room');

    await user.choose('tv-room-hallway');
    await user.choose('tv-device-lock.front_door');
    await user.choose('tv-control-unlock');
    await user.sees('Unlock Front door lock?');
    await user.hasFocus('tv-guarded-cancel');
    await user.looksRight();
    await picture('door');
    await user.press('back', 'back', 'back', 'back');
    await user.hasFocus('tv-tab-rooms');

    for (const tab of ['scenes', 'cameras', 'settings']) {
      await user.walkTo(`tv-tab-${tab}`);
      await wait(400);
      await user.press('down');
      await user.isSafe();
      await wait(200);
      await user.looksRight();
      await picture(tab);
      await user.press('back');
      await user.hasFocus(`tv-tab-${tab}`);
    }
    // On the tabs Back leaves the app. A console's browser has nothing behind the page.
    await user.press('back');
    await wait(300);
    if (fromPackage) await user.sees('Leave Haus?');
    else await user.hasFocus('tv-tab-settings');

    const memory = await browser.memory();
    const megabytes = memory === undefined ? 'unknown' : Math.round(memory / 1024 / 1024);
    console.log(`  script memory: ${megabytes} MB of ${HEAP_BUDGET / 1024 / 1024}`);
    if (memory !== undefined && memory > HEAP_BUDGET)
      throw new Error('The page takes too much memory.');
    same('complaints', await browser.complaints(), []);
  } catch (error) {
    await tell(browser, hand, error);
    throw error;
  } finally {
    await browser.close();
    hub.close();
  }
}

const WALKS: Readonly<Record<string, () => Promise<void>>> = {
  'an LG remote comes into a home and leaves': () => comingIn('webos'),
  'a Samsung remote comes into a home and leaves': () => comingIn('tizen'),
  'arrows alone use the whole home': () => atHome('remote'),
  // Edge on a console is always new, and only that build is made for it.
  ...(page === 'tv' ? { 'a controller alone uses the whole home': () => atHome('pad') } : {}),
};
const probe = await launch(1080, AGENTS.webos);
console.log(probe.name);
await probe.close();
let failed = 0;
const left = Object.entries(WALKS);
/** Two at a time, which a small computer can still do without being slow to answer. */
async function walkOn(): Promise<void> {
  for (let next = left.shift(); next; next = left.shift()) {
    const [title, walk] = next;
    const from = Date.now();
    try {
      await walk();
      console.log(`PASS ${title} (${Math.round((Date.now() - from) / 1000)} s)`);
    } catch (error) {
      failed++;
      console.error(`FAIL ${title}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}
// The browsers with a window all want the same display and port.
const alone = !(Number(/^\w*Chrome\/(\d+)/.exec(probe.name)?.[1]) >= FIRST_HEADLESS);
await Promise.all(alone ? [walkOn()] : [walkOn(), walkOn()]);
process.exitCode = failed ? 1 : 0;
