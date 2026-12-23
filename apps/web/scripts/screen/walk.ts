/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/**
 * Uses the TV page as somebody with a remote or a controller does, in a real browser. The browser
 * is the first argument, so the same walk runs in the oldest engine of a TV and in today's. It
 * shows that the page works in that engine, and not that it works on a TV.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Browser, wait } from './browser.ts';
import { openStandIn, PHONE_CODE } from './hub.ts';
import { FAKE_PAD, User } from './user.ts';

/** Script memory after everything was opened once. LG and Samsung close an app that takes too much. */
const HEAP_BUDGET = 32 * 1024 * 1024;

const web = resolve(import.meta.dirname, '../..');
const [path, name = 'browser'] = process.argv.slice(2);
if (!path) throw new Error('Usage: walk.ts <browser> [name of the folder for pictures]');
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

async function begin(platform: keyof typeof AGENTS, before = ''): Promise<Browser> {
  // Edge on an Xbox keeps a part of the screen for itself.
  const browser = await Browser.launch(path ?? '', 1920, platform === 'xbox' ? 880 : 1080);
  await browser.send('Emulation.setUserAgentOverride', { userAgent: AGENTS[platform] });
  if (before) await browser.send('Page.addScriptToEvaluateOnNewDocument', { source: before });
  return browser;
}

const packaged = (platform: string) =>
  pathToFileURL(join(web, 'dist/screen', platform, 'index.html')).href;

/** From the package to the hub, up to its door, and back out of the app. */
async function comingIn(platform: 'webos' | 'tizen'): Promise<void> {
  const hub = await openStandIn(join(web, 'dist'));
  // Samsung closes an app with a function of the TV, and only for a page of the package.
  const browser = await begin(
    platform,
    platform === 'tizen'
      ? `if (location.protocol === 'file:') window.tizen = { application: { getCurrentApplication: () => ({ exit: () => { document.title = 'closed'; } }) } };`
      : `window.close = () => { document.title = 'closed'; };`,
  );
  try {
    const user = new User(browser, 'remote', platform === 'webos' ? 461 : 10009);
    await browser.send('Page.navigate', { url: packaged(platform) });
    await user.sees('Connect your home');
    await user.choose('tv-address');
    for (const sign of hub.address) await user.choose(`tv-key-${sign}`);
    await user.choose('tv-address-connect');
    await user.sees('Our home');
    same('page', await browser.text('location.pathname'), '/tv/index.html');
    await user.choose('tv-server-here');
    await user.sees('Let this TV into Our home');
    await writeFile(join(pictures, `${platform}-code.png`), await browser.picture());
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
    same('focus of the question', await user.focused(), 'tv-leave-stay');
    await user.press('select');
    await user.sees('Our home');
    await user.press('back');
    await user.sees('Leave Haus?');
    await user.choose('tv-leave-exit');
    await user.until('the end of the app', "document.title === 'closed'");
    same('complaints', browser.complaints, []);
  } finally {
    await browser.close();
    hub.close();
  }
}

/** Every page of the demo home, a lamp, a door that asks, and how much memory it all took. */
async function atHome(hand: 'remote' | 'pad'): Promise<void> {
  const hub = await openStandIn(join(web, 'dist'));
  const browser = await begin(hand === 'pad' ? 'xbox' : 'webos', hand === 'pad' ? FAKE_PAD : '');
  try {
    const user = new User(browser, hand, 461);
    await browser.send('Page.navigate', {
      url: hand === 'pad' ? `${hub.origin}/tv/index.html` : packaged('webos'),
    });
    await user.seesItem('tv-demo');
    // A button of the first moment was meant for the page before, and the app ignores it.
    await wait(600);
    await user.choose('tv-demo');
    await user.seesItem('tv-tab-home');
    await user.isSafe();
    await user.isStyled();
    const picture = async (page: string) =>
      writeFile(join(pictures, `${hand}-${page}.png`), await browser.picture());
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
    await user.isStyled();
    await user.press('back');
    same('focus after the lamp', await user.focused(), 'tv-device-light.corner_lamp');
    await user.press('back');
    same('focus after the room', await user.focused(), 'tv-room-living_room');

    await user.choose('tv-room-hallway');
    await user.choose('tv-device-lock.front_door');
    await user.choose('tv-control-unlock');
    await user.sees('Unlock Front door lock?');
    same('answer about the door', await user.focused(), 'tv-guarded-cancel');
    await picture('door');
    await user.press('back', 'back', 'back', 'back');
    same('focus after everything', await user.focused(), 'tv-tab-rooms');

    for (const page of ['scenes', 'cameras', 'settings']) {
      await user.walkTo(`tv-tab-${page}`);
      await wait(400);
      await user.press('down');
      await user.isSafe();
      await wait(200);
      await picture(page);
      await user.press('back');
      same(`focus after ${page}`, await user.focused(), `tv-tab-${page}`);
    }
    // On the tabs Back leaves the app. A console's browser has nothing behind the page.
    await user.press('back');
    await wait(300);
    if (hand === 'remote') await user.sees('Leave Haus?');
    else same('focus after Back on a console', await user.focused(), 'tv-tab-settings');

    await browser.send('HeapProfiler.collectGarbage');
    const { usedSize } = await browser.send('Runtime.getHeapUsage');
    console.log(
      `  script memory: ${Math.round(Number(usedSize) / 1024 / 1024)} MB of ${HEAP_BUDGET / 1024 / 1024}`,
    );
    if (!(Number(usedSize) <= HEAP_BUDGET)) throw new Error('The page takes too much memory.');
    same('complaints', browser.complaints, []);
  } catch (error) {
    if (!browser.closed)
      await writeFile(join(pictures, `${hand}-failed.png`), await browser.picture());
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
  'a controller alone uses the whole home': () => atHome('pad'),
};
const probe = await Browser.launch(path);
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
await Promise.all([walkOn(), walkOn()]);
process.exitCode = failed ? 1 : 0;
