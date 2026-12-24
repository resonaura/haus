/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { wait, type Screen } from './browser.ts';

export type Button = 'up' | 'down' | 'left' | 'right' | 'select' | 'back';
type Box = {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
};

const isBox = (value: unknown): value is Box =>
  typeof value === 'object' && value !== null && typeof Reflect.get(value, 'x') === 'number';

const CODES: Readonly<Record<Exclude<Button, 'back'>, readonly [string, number]>> = {
  up: ['ArrowUp', 38],
  down: ['ArrowDown', 40],
  left: ['ArrowLeft', 37],
  right: ['ArrowRight', 39],
  select: ['Enter', 13],
};
const PAD: Readonly<Record<Button, number>> = {
  select: 0,
  back: 1,
  up: 12,
  down: 13,
  left: 14,
  right: 15,
};

/** A controller that is only in the page. The browser is told of it as of a real one. */
export const FAKE_PAD = `(() => {
  const buttons = Array.from({ length: 17 }, () => ({ pressed: false, touched: false, value: 0 }));
  const pad = { id: 'Haus test pad', index: 0, connected: true, mapping: 'standard', axes: [0, 0, 0, 0], buttons, timestamp: 0 };
  window.hausPad = pad;
  window.hausLooks = 0;
  navigator.getGamepads = () => (window.hausLooks++, [pad, null, null, null]);
})()`;

/** Somebody in front of the TV. They have a few buttons, and no pointer and no keyboard. */
export class User {
  private readonly browser: Screen;
  private readonly hand: 'remote' | 'pad';
  private readonly backCode: number;

  /** What has the focus, in the page's own words. */
  private readonly focus: string;

  constructor(
    browser: Screen,
    hand: 'remote' | 'pad',
    backCode = 27,
    focus = 'document.activeElement',
  ) {
    this.focus = focus;
    this.browser = browser;
    this.hand = hand;
    this.backCode = backCode;
  }

  async press(...buttons: readonly Button[]): Promise<void> {
    for (const button of buttons) {
      await this.down(button);
      await wait(40);
      await this.up(button);
      await wait(90);
    }
  }

  /** Holds Select until the page says that it is held. */
  async hold(): Promise<void> {
    await this.down('select');
    if (this.hand === 'remote') {
      await wait(400);
      await this.key('select', true, true);
    } else await wait(700);
    await this.up('select');
    await wait(120);
  }

  private down = (button: Button) =>
    this.hand === 'pad' ? this.pad(button, true) : this.key(button, true);
  private up = (button: Button) =>
    this.hand === 'pad' ? this.pad(button, false) : this.key(button, false);

  private async pad(button: Button, pressed: boolean): Promise<void> {
    const looks = async () => Number(await this.browser.text('window.hausLooks'));
    await this.browser.text(`(window.hausPad.buttons[${PAD[button]}].pressed = ${pressed})`);
    // A page sees a controller once in a frame, and a busy computer may take long for one. People
    // press for longer than that, so this waits until the page has looked: twice in each frame.
    const before = await looks();
    for (let look = 0; look < 100; look++) {
      if ((await looks()) >= before + 3) return;
      await wait(20);
    }
    throw new Error('The page does not look at the controller.');
  }

  private async key(button: Button, down: boolean, again = false): Promise<void> {
    const [name, code] =
      button === 'back'
        ? ([this.backCode === 27 ? 'Escape' : 'GoBack', this.backCode] as const)
        : CODES[button];
    await this.browser.key({ name, code, again }, down);
  }

  focused = (): Promise<string> => this.browser.text(`(${this.focus} || { id: '' }).id`);

  async until(what: string, expression: string): Promise<void> {
    for (let look = 0; look < 100; look++) {
      if ((await this.browser.text(`Boolean(${expression})`).catch(() => '')) === 'true') return;
      await wait(100);
    }
    const state = await this.browser.text(
      "document.readyState + ', ' + document.scripts.length + ' scripts, ' + typeof window.hausStyle + ', ' + document.documentElement.innerHTML.length",
    );
    throw new Error(
      `${what} did not come (${state}). Focus: ${await this.focused()}. Page: ${(await this.browser.text('document.body.innerText')).slice(0, 600)}`,
    );
  }

  /** The focus comes a moment after what it is on. */
  hasFocus = (id: string) =>
    this.until(`focus on ${id}`, `(${this.focus} || { id: '' }).id === ${JSON.stringify(id)}`);
  sees = (words: string) =>
    this.until(`"${words}"`, `document.body.innerText.indexOf(${JSON.stringify(words)}) >= 0`);
  seesItem = (id: string) => this.until(id, `document.getElementById(${JSON.stringify(id)})`);

  private box = (expression: string): Promise<Box> =>
    this.browser.read(
      `(function () { var node = ${expression}; if (!node) return null; var box = node.getBoundingClientRect(); return { id: node.id, x: box.left + box.width / 2, y: box.top + box.height / 2, width: box.width, height: box.height }; })()`,
      isBox,
    );

  /** Goes to something as people do: towards it, and another way when that one is closed. */
  async walkTo(id: string): Promise<void> {
    await this.seesItem(id);
    const visited: string[] = [];
    for (let step = 0; step < 60; step++) {
      const here = await this.box(this.focus);
      if (here.id === id) return;
      visited.push(here.id);
      const there = await this.box(`document.getElementById(${JSON.stringify(id)})`);
      const [x, y] = [there.x - here.x, there.y - here.y];
      const across: Button = x > 0 ? 'right' : 'left';
      const along: Button = y > 0 ? 'down' : 'up';
      const row = Math.abs(y) < (here.height + there.height) / 4;
      const ways = row ? [across, along] : [along, across];
      // The first way only led in a circle, so somebody would try the other one.
      if (visited.filter((id) => id === here.id).length > 1) ways.reverse();
      for (const way of ways) {
        await this.press(way);
        if ((await this.focused()) !== here.id) break;
      }
      if ((await this.focused()) === here.id) break;
      await wait(120);
    }
    throw new Error(`No way to ${id}: ${visited.join(' > ')}. ${await this.trace()}`);
  }

  /** What the page makes of a key, for a walk that got stuck. */
  private async trace(): Promise<string> {
    await this.browser.text(
      `(function () { window.hausKeys = [document.hasFocus()]; ['keydown', 'keyup'].forEach(function (type) { window.addEventListener(type, function (event) { setTimeout(function () { window.hausKeys.push([type, event.key, event.keyCode, event.defaultPrevented, document.activeElement.id]); }, 0); }, true); }); })()`,
    );
    await this.press('down', 'right');
    return this.browser.text('JSON.stringify(window.hausKeys)');
  }

  async choose(id: string): Promise<void> {
    await this.walkTo(id);
    await this.press('select');
  }

  /** No button has the looks of the browser, which an engine gives back when it drops a style. */
  async isStyled(): Promise<void> {
    const behind = await this.browser.text(
      `[document.documentElement, document.body, document.getElementById('root').firstElementChild]
        .map(function (part) { return getComputedStyle(part).backgroundColor; })
        .filter(function (color) { return !/^(transparent|rgba)/.test(color); })`,
    );
    if (!behind || behind.includes('255')) throw new Error(`The page is not dark: ${behind}`);
    const plain = await this.browser.text(`[].slice.call(document.querySelectorAll('button'))
      .filter(function (button) {
        var style = getComputedStyle(button);
        return (
          style.borderTopStyle === 'outset' ||
          style.outlineStyle !== 'none' ||
          style.backgroundColor === 'rgb(239, 239, 239)' ||
          (button.getAttribute('data-kgx-kind') && !/flex$/.test(style.display) && !button.hasAttribute('data-line'))
        );
      })
      .map(function (button) { return button.id; })`);
    if (plain) throw new Error(`These look as the browser made them: ${plain}`);
  }

  async looksRight(): Promise<void> {
    await this.isStyled();
    await this.isInside();
    await this.isSeen();
    await this.isArranged();
  }

  /** Nothing covers or cuts off what has the focus, which its place alone does not tell. */
  private async isSeen(): Promise<void> {
    const over = await this.browser.text(`(function () {
      var node = ${this.focus};
      if (!node) return 'nothing has the focus';
      var box = node.getBoundingClientRect();
      var top = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      if (top && node.contains(top)) return '';
      return node.id + ' is under ' + (top ? top.tagName + ' ' + top.id : 'nothing');
    })()`);
    if (over) throw new Error(`Not to be seen: ${over}`);
  }

  /** What is in a button stands in its middle, or from edge to edge, as its styles say. */
  private async isArranged(): Promise<void> {
    const off = await this.browser.text(`[].slice.call(document.querySelectorAll('button'))
      .map(function (button) {
        var own = getComputedStyle(button);
        var column = (own.flexDirection || own.webkitFlexDirection) === 'column';
        var along = own.justifyContent || own.webkitJustifyContent;
        var across = own.alignItems || own.webkitAlignItems;
        var box = button.getBoundingClientRect();
        // A stretched part is in the middle even when its words are not, so the words count.
        var parts = [].slice.call(button.children).filter(function (part) {
          return getComputedStyle(part).position !== 'absolute';
        }).map(function (part) {
          var words = document.createRange();
          words.selectNodeContents(part);
          return words.getBoundingClientRect();
        });
        if (!parts.length || !box.width) return '';
        var first = parts[0], last = parts[parts.length - 1], wrong = [0];
        if ((column ? across : along) === 'center')
          wrong.push((first.left + (column ? first : last).right - box.left - box.right) / 2);
        if ((column ? along : across) === 'center')
          wrong.push((first.top + (column ? last : first).bottom - box.top - box.bottom) / 2);
        if (column && along === 'space-between' && parts.length > 1)
          wrong.push(box.bottom - parseFloat(own.paddingBottom) - last.bottom);
        wrong = Math.max.apply(null, wrong.map(Math.abs));
        return wrong > 4 ? button.id + ' by ' + Math.round(wrong) : '';
      })
      .filter(Boolean)`);
    if (off) throw new Error(`Not where it belongs in its button: ${off}`);
  }

  /** No words run out of their button. */
  async isInside(): Promise<void> {
    const out = await this.browser.text(`[].slice.call(document.querySelectorAll('button span'))
      .filter(function (words) {
        var button = words.parentElement;
        while (button.tagName !== 'BUTTON') button = button.parentElement;
        var box = button.getBoundingClientRect();
        var own = words.getBoundingClientRect();
        return own.left < box.left - 1 || own.right > box.right + 1;
      })
      .map(function (words) {
        var boxes = words.textContent;
        for (var node = words; node.tagName !== 'BUTTON'; node = node.parentElement)
          boxes += ' < ' + node.offsetWidth + ' ' + getComputedStyle(node).display;
        return boxes;
      })`);
    if (out) throw new Error(`These run out of their button: ${out}`);
  }

  /** What has the focus is whole on a screen that cuts off its edges. */
  async isSafe(): Promise<void> {
    const box = await this.box(this.focus);
    const size = await this.browser.read(
      '({ x: window.innerWidth, y: window.innerHeight, id: "", width: 0, height: 0 })',
      isBox,
    );
    const edge = 0.025;
    const [left, top] = [box.x - box.width / 2, box.y - box.height / 2];
    if (
      left < size.x * edge ||
      top < size.y * edge ||
      left + box.width > size.x * (1 - edge) ||
      top + box.height > size.y * (1 - edge)
    )
      throw new Error(`${box.id} is at the edge of the screen: ${JSON.stringify(box)}`);
  }
}
