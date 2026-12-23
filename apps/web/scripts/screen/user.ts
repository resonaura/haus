/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { wait, type Browser } from './browser.ts';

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
  navigator.getGamepads = () => [pad, null, null, null];
})()`;

/** Somebody in front of the TV. They have a few buttons, and no pointer and no keyboard. */
export class User {
  private readonly browser: Browser;
  private readonly hand: 'remote' | 'pad';
  private readonly backCode: number;

  constructor(browser: Browser, hand: 'remote' | 'pad', backCode = 27) {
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
      await this.key('select', 'rawKeyDown', true);
    } else await wait(700);
    await this.up('select');
    await wait(120);
  }

  private down = (button: Button) =>
    this.hand === 'pad' ? this.pad(button, true) : this.key(button, 'keyDown');
  private up = (button: Button) =>
    this.hand === 'pad' ? this.pad(button, false) : this.key(button, 'keyUp');

  private async pad(button: Button, pressed: boolean): Promise<void> {
    await this.browser.text(`(window.hausPad.buttons[${PAD[button]}].pressed = ${pressed})`);
  }

  private async key(button: Button, type: string, autoRepeat = false): Promise<void> {
    const [key, code] = button === 'back' ? (['GoBack', this.backCode] as const) : CODES[button];
    await this.browser.send('Input.dispatchKeyEvent', {
      type: button === 'select' || type === 'keyUp' ? type : 'rawKeyDown',
      key: this.backCode === 27 && button === 'back' ? 'Escape' : key,
      windowsVirtualKeyCode: code,
      autoRepeat,
      ...(button === 'select' && type === 'keyDown' ? { text: '\r' } : {}),
    });
  }

  focused = (): Promise<string> => this.browser.text("document.activeElement?.id ?? ''");

  async until(what: string, expression: string): Promise<void> {
    for (let look = 0; look < 100; look++) {
      if ((await this.browser.text(`Boolean(${expression})`).catch(() => '')) === 'true') return;
      await wait(100);
    }
    throw new Error(
      `${what} did not come. Focus: ${await this.focused()}. Page: ${(await this.browser.text('document.body.innerText')).slice(0, 600)}`,
    );
  }

  sees = (words: string) =>
    this.until(`"${words}"`, `document.body.innerText.includes(${JSON.stringify(words)})`);
  seesItem = (id: string) => this.until(id, `document.getElementById(${JSON.stringify(id)})`);

  private box = (expression: string): Promise<Box> =>
    this.browser.read(
      `(() => { const node = ${expression}; if (!node) return null; const { x, y, width, height } = node.getBoundingClientRect(); return { id: node.id, x: x + width / 2, y: y + height / 2, width, height }; })()`,
      isBox,
    );

  /** Goes to something as people do: towards it, and another way when that one is closed. */
  async walkTo(id: string): Promise<void> {
    await this.seesItem(id);
    const visited: string[] = [];
    for (let step = 0; step < 60; step++) {
      const here = await this.box('document.activeElement');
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
    throw new Error(`No way to ${id}: ${visited.join(' > ')}`);
  }

  async choose(id: string): Promise<void> {
    await this.walkTo(id);
    await this.press('select');
  }

  /** No button has the looks of the browser, which an engine gives back when it drops a style. */
  async isStyled(): Promise<void> {
    const plain = await this.browser.text(`[...document.querySelectorAll('button')]
      .filter((button) => {
        const style = getComputedStyle(button);
        return (
          style.borderTopStyle === 'outset' ||
          style.outlineStyle !== 'none' ||
          style.backgroundColor === 'rgb(239, 239, 239)' ||
          (button.dataset.kgxKind && style.display !== 'flex')
        );
      })
      .map((button) => button.id)`);
    if (plain) throw new Error(`These look as the browser made them: ${plain}`);
  }

  /** What has the focus is whole on a screen that cuts off its edges. */
  async isSafe(): Promise<void> {
    const box = await this.box('document.activeElement');
    const size = await this.browser.read(
      '({ x: innerWidth, y: innerHeight, id: "", width: 0, height: 0 })',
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
