/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/**
 * Uses the simple page for older TVs with arrows and OK, and once with a pointer. The first argument
 * is a Chromium or a PhantomJS. The hub is a stand-in with the rules of the real one.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { Browser, wait, type Screen } from './browser.ts';
import { openStandIn, PHONE_CODE } from './hub.ts';
import { Phantom } from './phantom.ts';
import { User } from './user.ts';

const web = resolve(import.meta.dirname, '../..');
const [path = '', name = 'browser', picks = ''] = process.argv.slice(2);
if (!path) throw new Error('Usage: classic.ts <browser> [folder for pictures] [page of /tv.html]');
const pictures = join(web, 'dist/screen/pictures', name);
await mkdir(pictures, { recursive: true });

/** LG of 2012, which is also what the page is measured for. */
const SIZE = [1280, 720] as const;
const AGENT =
  'Mozilla/5.0 (Linux; NetCast; U) AppleWebKit/534.26+ (KHTML, like Gecko) Version/5.0 Safari/534.26+';
const launch = (): Promise<Screen> =>
  /phantomjs/.test(path)
    ? Phantom.launch(path, ...SIZE, AGENT)
    : Browser.launch(path, ...SIZE, AGENT);

function same(what: string, found: unknown, wanted: unknown): void {
  if (JSON.stringify(found) !== JSON.stringify(wanted))
    throw new Error(`${what}: ${JSON.stringify(found)} and not ${JSON.stringify(wanted)}`);
}

/** Nothing lies on something else, and no name runs out of its card. */
const MESS = `(function () {
  var stops = [].slice.call(document.querySelectorAll('.stop'));
  var mess = [];
  for (var a = 0; a < stops.length; a++) {
    var one = stops[a].getBoundingClientRect();
    if (one.right > window.innerWidth) mess.push(stops[a].id + ' is out of the screen');
    for (var b = a + 1; b < stops.length; b++) {
      var two = stops[b].getBoundingClientRect();
      if (one.left < two.right && two.left < one.right && one.top < two.bottom && two.top < one.bottom)
        mess.push(stops[a].id + ' lies on ' + stops[b].id);
    }
  }
  return mess.join(', ');
})()`;

async function walk(browser: Screen, hub: Awaited<ReturnType<typeof openStandIn>>) {
  const user = new User(browser, 'remote', 27, "document.querySelector('.here')");
  const picture = async (page: string) => {
    same(`order of ${page}`, await browser.text(MESS), '');
    await writeFile(join(pictures, `classic-${page}.png`), await browser.picture());
  };
  const place = () => browser.text('decodeURIComponent(location.hash)');
  await browser.open(`${hub.origin}/tv.html`);
  await user.until('a page', "/index\\.html$/.test(location.pathname)");
  const picked = await browser.text("location.pathname.split('/')[1]");
  console.log(`  /tv.html leads to ${picked}`);
  if (picks) same('page of /tv.html', picked, picks);
  if (picked !== 'tv-classic') await browser.open(`${hub.origin}/tv-classic/index.html`);

  await user.sees('Our home');
  await picture('door');
  const enter = async (code: string) => {
    await user.choose('let-in');
    await user.sees('Let this TV into Our home');
    if (code === PHONE_CODE) await picture('code');
    for (const sign of code) await user.choose(`key-${sign}`);
  };
  await enter('00000000');
  await user.sees('did not match');
  await enter(PHONE_CODE);
  await user.seesItem('tab-home');
  await user.sees('Corner lamp');
  await user.sees('On, 50%');
  await picture('home');

  await user.choose('thing-plug/ep_plug');
  await user.until(
    'the coffee machine',
    "/on/.test(document.getElementById('thing-plug/ep_plug').className)",
  );
  await user.choose('thing-lamp/ep_lamp');
  await user.seesItem('more');
  same('place of the lamp', await place(), '#thing=lamp/ep_lamp');
  await user.choose('more');
  await user.sees('60%');
  await picture('lamp');
  await user.choose('switch');
  await user.sees('Turn on');
  await user.press('back');
  await user.seesItem('tab-home');
  same('focus after the lamp', await user.focused(), 'thing-lamp/ep_lamp');
  same('commands', hub.told, [
    { endpointId: 'ep_plug', capability: 'on_off', command: 'turn_on' },
    {
      endpointId: 'ep_lamp',
      capability: 'on_off',
      command: 'turn_on',
      parameters: { brightness: 153 },
    },
    { endpointId: 'ep_lamp', capability: 'on_off', command: 'turn_off' },
  ]);

  // What another person does is here by itself.
  hub.states.ep_plug = { on_off: false };
  await user.until(
    'the change',
    "!/on/.test(document.getElementById('thing-plug/ep_plug').className)",
  );

  await user.choose('tab-rooms');
  await user.sees('Hall <b>& stairs</b>');
  await picture('rooms');
  await user.choose('room-attic');
  await user.sees('There is nothing here yet.');
  await user.press('back');
  await user.choose('room-hall');
  await user.sees('Garage door');
  await user.walkTo('thing-spot14/ep_spot14');
  await user.isSafe();
  await picture('hall');
  // A door, a siren and a light that is away answer to nothing here.
  hub.told.length = 0;
  for (const id of ['garage', 'lock', 'far']) await user.choose(`thing-${id}/ep_${id}`);
  await wait(300);
  same('commands to what is guarded', hub.told, []);
  same('siren', await browser.text("document.getElementById('thing-siren/ep_siren')"), 'null');
  await user.press('back');
  same('focus after the room', await user.focused(), 'room-hall');

  await user.choose('tab-scenes');
  await user.choose('scene-evening');
  await wait(300);
  same('scenes', hub.told, ['/api/scenes/evening/activate']);
  await picture('scenes');

  // LG's remote in the air and Samsung's browser move a pointer.
  const spot = await browser.text(
    "(function () { var box = document.getElementById('tab-settings').getBoundingClientRect(); return box.left + 20 + ' ' + (box.top + 20); })()",
  );
  const [x = 0, y = 0] = spot.split(' ').map(Number);
  await browser.click(x, y);
  await user.seesItem('sign-out');
  await picture('settings');
  await user.choose('sign-out');
  await user.seesItem('let-in');
  same('refused', hub.refused, []);
  same('complaints', await browser.complaints(), []);
}

const hub = await openStandIn(join(web, 'dist'), true);
const browser = await launch();
console.log(await browser.text('navigator.appVersion').catch(() => browser.name), browser.name);
const from = Date.now();
try {
  await walk(browser, hub);
  console.log(
    `PASS arrows and a pointer use the simple page (${Math.round((Date.now() - from) / 1000)} s)`,
  );
} catch (error) {
  console.error(`FAIL ${error instanceof Error ? error.message : String(error)}`);
  console.error(`  complaints: ${JSON.stringify(await browser.complaints().catch(() => []))}`);
  const last = await browser.picture().catch(() => undefined);
  if (last) await writeFile(join(pictures, 'classic-failed.png'), last);
  process.exitCode = 1;
} finally {
  await browser.close();
  hub.close();
}
