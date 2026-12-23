/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/**
 * The home on a TV of 2011 to 2015. It is a page of its own in the language of that time: the
 * places in it are parts of the address, so the Back of the browser leads through them.
 */
import { bar, button, heading, namedTile, row, thingTile, words, type Sheet } from './draw.js';
import { focused, followPointer, move, press, setStops, type Way } from './focus.js';
import { levelCommand, switchCommand, type Named, type Thing } from './home.js';
import { knock, run, seen, send, signOut, start, stopKnocking, tellCode } from './hub.js';

const CODE_KEYS = '0123456789ABCDEF';
const CODE_LENGTH = 8;
const AT_MOST = 15;
const STEP = 10;

let code = '';
let drawn = '';
let place = '';
/** Where the focus was on a page, for coming back to it. */
const left: Record<string, string> = {};

const route = (): string => decodeURIComponent(window.location.hash.replace(/^#/, ''));
const open = (next: string) => {
  window.location.hash = encodeURIComponent(next);
};
/** Tabs are beside each other, so going between them leaves no way back. */
const change = (next: string) => window.location.replace(`#${encodeURIComponent(next)}`);

function find<T extends { readonly id: string }>(all: readonly T[], id: string): T | undefined {
  for (let index = 0; index < all.length; index++) if (all[index]?.id === id) return all[index];
  return undefined;
}

const roomName = (id: string): string => find(seen.rooms, id)?.name || '';

function use(item: Thing): void {
  if (item.level) open(`thing=${item.id}`);
  else if (item.switches) send(item, switchCommand(item));
}

function things(sheet: Sheet, all: readonly Thing[], rooms: boolean): string {
  let html = '';
  for (let index = 0; index < all.length; index++) {
    const item = all[index];
    if (item) html += thingTile(sheet, item, rooms ? roomName(item.room) : '', () => use(item));
  }
  return row(html);
}

function scenes(sheet: Sheet, all: readonly Named[]): string {
  let html = '';
  for (let index = 0; index < all.length; index++) {
    const item = all[index];
    if (item)
      html += namedTile(sheet, `scene-${item.id}`, item, roomName(item.room), () => run(item));
  }
  return row(html);
}

function tabs(sheet: Sheet, now: string): string {
  const names: readonly (readonly [string, string])[] = [
    ['home', 'Home'],
    ['rooms', 'Rooms'],
    ['scenes', 'Scenes'],
    ['settings', 'Settings'],
  ];
  let html = '';
  for (let index = 0; index < names.length; index++) {
    const [id = '', label = ''] = names[index] || [];
    html += button(sheet, `tab-${id}`, label, () => change(id), id === now ? 'tab now' : 'tab');
  }
  return `<div id="tabs">${html}</div>`;
}

function roomThings(id: string): readonly Thing[] {
  const found: Thing[] = [];
  for (let index = 0; index < seen.things.length; index++) {
    const item = seen.things[index];
    if (item && item.room === id) found.push(item);
  }
  return found;
}

function level(sheet: Sheet, item: Thing): string {
  const { level: now } = item;
  const to = (by: number) => () => {
    const fresh = find(seen.things, item.id);
    if (fresh?.level) send(fresh, levelCommand(fresh, (fresh.level.value || 0) + by));
  };
  let html = heading(item.name) + words(`${item.state} · ${roomName(item.room)}`, 'quiet');
  if (item.switches)
    html += row(
      button(sheet, 'switch', item.on ? 'Turn off' : 'Turn on', () => {
        const fresh = find(seen.things, item.id);
        if (fresh) send(fresh, switchCommand(fresh));
      }),
    );
  if (now)
    html +=
      bar(now.name, now.value) +
      row(button(sheet, 'less', '–', to(-STEP)) + button(sheet, 'more', '+', to(STEP)));
  return html + row(button(sheet, 'close', 'Close', () => window.history.back()));
}

function home(sheet: Sheet, now: string): string {
  const cut = now.indexOf('=');
  const kind = cut < 0 ? now : now.slice(0, cut);
  const id = cut < 0 ? '' : now.slice(cut + 1);
  const item = kind === 'thing' ? find(seen.things, id) : undefined;
  if (item) return level(sheet, item);
  const room = kind === 'room' ? find(seen.rooms, id) : undefined;
  if (room) {
    const inside = roomThings(room.id);
    return (
      tabs(sheet, 'rooms') +
      heading(room.name) +
      (inside.length ? things(sheet, inside, false) : words('There is nothing here yet.', 'quiet'))
    );
  }
  if (kind === 'rooms') {
    let html = '';
    for (let index = 0; index < seen.rooms.length; index++) {
      const next = seen.rooms[index];
      if (!next) continue;
      const count = roomThings(next.id).length;
      html += namedTile(
        sheet,
        `room-${next.id}`,
        next,
        count === 1 ? '1 device' : `${count} devices`,
        () => open(`room=${next.id}`),
      );
    }
    return tabs(sheet, 'rooms') + heading('Rooms') + row(html);
  }
  if (kind === 'scenes')
    return tabs(sheet, 'scenes') + heading('Scenes') + scenes(sheet, seen.scenes);
  if (kind === 'settings')
    return (
      tabs(sheet, 'settings') +
      heading(seen.hub) +
      words('This is the simple page for older TVs. A phone has everything else.', 'quiet') +
      row(button(sheet, 'sign-out', 'Sign out on this TV', signOut))
    );
  return (
    tabs(sheet, 'home') +
    heading('Devices') +
    things(sheet, seen.things.slice(0, AT_MOST), true) +
    (seen.scenes.length ? heading('Scenes') + scenes(sheet, seen.scenes.slice(0, 5)) : '')
  );
}

function door(sheet: Sheet): string {
  if (seen.phase === 'looking') return heading('Haus') + words('Looking for your home…', 'quiet');
  if (seen.phase === 'unsafe')
    return (
      heading('This TV cannot be let in') +
      words('Its browser does not tell the hub which page asks, so the hub refuses it.', 'quiet')
    );
  if (seen.phase === 'new')
    return (
      heading('This home is new') +
      words('Set it up on a phone or a computer first. Then come back to this TV.', 'quiet') +
      row(button(sheet, 'let-in', 'Try again', knock))
    );
  if (seen.phase === 'door')
    return (
      heading(seen.hub) +
      words(
        'Somebody who is already in the home lets this TV in, with a code on a phone.',
        'quiet',
      ) +
      row(button(sheet, 'let-in', seen.busy ? 'Asking…' : 'Let this TV in', knock, 'filled'))
    );
  const type = (sign: string) => () => {
    if (seen.busy || code.length >= CODE_LENGTH) return;
    code += sign;
    const whole = code;
    if (whole.length === CODE_LENGTH) {
      code = '';
      tellCode(whole);
    } else draw();
  };
  let keys = '';
  for (let index = 0; index < CODE_KEYS.length; index++) {
    const sign = CODE_KEYS.charAt(index);
    if (index === 8) keys += '</div><div class="row">';
    keys += button(sheet, `key-${sign}`, sign, type(sign), 'key');
  }
  let shown = '';
  for (let index = 0; index < CODE_LENGTH; index++)
    shown += (index === 4 ? ' ' : '') + (code.charAt(index) || '·');
  return (
    heading(`Let this TV into ${seen.hub}`) +
    words('Open Haus on a phone that is in this home. It shows a code for this TV.', 'quiet') +
    words(shown, 'code') +
    row(keys) +
    row(
      button(sheet, 'delete', 'Delete', () => {
        code = code.slice(0, -1);
        draw();
      }) +
        button(sheet, 'cancel', 'Cancel', () => {
          code = '';
          stopKnocking();
        }),
    )
  );
}

/** Draws only what is different, because a slow TV shows every drawing. */
function draw(): void {
  const page = document.getElementById('page');
  if (!page) return;
  const sheet: Sheet = { html: '', stops: [] };
  const now = seen.phase === 'home' ? route() || 'home' : seen.phase;
  sheet.html = seen.phase === 'home' ? home(sheet, now) : door(sheet);
  const says = seen.offline ? 'The hub does not answer. This is what was last known.' : seen.error;
  if (says) sheet.html = words(says, 'says') + sheet.html;
  const moved = now !== place;
  if (moved) {
    left[place] = focused();
    page.style.top = '0px';
    place = now;
  }
  if (sheet.html !== drawn) {
    page.innerHTML = drawn = sheet.html;
    setStops(sheet.stops, moved ? left[now] || '' : focused());
  } else setStops(sheet.stops, focused());
}

const WAYS: Readonly<Record<number, Way>> = { 37: 'left', 38: 'up', 39: 'right', 40: 'down' };
/** Back of LG and of Samsung, where the browser leaves it to the page, and of a keyboard. */
const BACK = / (461|10009|27) /;
const SAMSUNG_BACK = 88;
const samsung = /SmartHub|Maple/.test(navigator.userAgent);

function back(): void {
  if (seen.phase === 'code') {
    code = '';
    stopKnocking();
  } else window.history.back();
}

function keyDown(event: KeyboardEvent): boolean {
  const way = WAYS[event.keyCode];
  const isBack = BACK.test(` ${event.keyCode} `) || (samsung && event.keyCode === SAMSUNG_BACK);
  if (!way && event.keyCode !== 13 && !isBack) return true;
  if (way) move(way);
  // A button that is held presses once, or a lamp would blink.
  else if (isBack) back();
  else if (!event.repeat && !held) press();
  if (event.keyCode === 13) held = true;
  event.preventDefault();
  return false;
}
let held = false;

function fit(): void {
  const height = window.innerHeight || document.documentElement.clientHeight;
  const width = window.innerWidth || document.documentElement.clientWidth;
  document.body.style.fontSize = `${Math.max(8, Math.min(height / 45, width / 80))}px`;
}

fit();
window.onresize = fit;
window.onhashchange = draw;
document.onkeydown = keyDown;
document.onkeyup = () => {
  held = false;
};
followPointer();
draw();
start(draw);
