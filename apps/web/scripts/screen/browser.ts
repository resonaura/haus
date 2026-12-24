/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { execFile, spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { DevToolsSocket } from './socket.ts';

const OLD_PORT = 9333;

type Fields = Readonly<Record<string, unknown>>;

export const wait = (ms: number) => new Promise<void>((done) => void setTimeout(done, ms));

export interface Key {
  readonly name: string;
  readonly code: number;
  /** The key is held, and says so again. */
  readonly again?: boolean;
}

/** What the walks need of a browser, however old it is. */
export interface Screen {
  readonly name: string;
  open(url: string): Promise<void>;
  read<T>(expression: string, check: (value: unknown) => value is T): Promise<T>;
  text(expression: string): Promise<string>;
  key(key: Key, down: boolean): Promise<void>;
  click(x: number, y: number): Promise<void>;
  picture(): Promise<Buffer>;
  /** Bytes of the page's script memory, as far as the browser tells it. */
  memory(): Promise<number | undefined>;
  /** What the page complained about. */
  complaints(): Promise<readonly string[]>;
  close(): Promise<void>;
}

/** Chromium without a window came with 59. An older one needs a display, which Xvfb gives in CI. */
export const FIRST_HEADLESS = 59;

const major = async (path: string): Promise<number> => {
  const child = spawn(path, ['--version', '--no-sandbox'], { stdio: ['ignore', 'pipe', 'ignore'] });
  let text = '';
  for await (const part of child.stdout) text += String(part);
  return Number(/ (\d+)\./.exec(text)?.[1] ?? 0);
};

/**
 * A browser over its DevTools protocol. Playwright speaks only to the browsers of today, and this
 * has to speak to Chromium of 2013 as well, so newer calls may be missing.
 */
export class Browser implements Screen {
  private last = 0;
  private readonly asked = new Map<
    number,
    { done(value: Fields): void; fail(error: Error): void }
  >();
  private readonly heard: string[] = [];
  private isOld = false;
  closed = false;

  private readonly socket: DevToolsSocket;
  readonly name: string;
  private readonly stop: () => Promise<void>;

  private constructor(socket: DevToolsSocket, name: string, stop: () => Promise<void>) {
    this.socket = socket;
    this.name = name;
    this.stop = stop;
    // Chromium of 2013 sends an empty text now and then.
    socket.onText = (text) => text && this.hear(JSON.parse(text));
    socket.onClose = () => {
      this.closed = true;
      for (const { fail } of this.asked.values()) fail(new Error('The page is closed.'));
      this.asked.clear();
    };
  }

  /** The page is as big as asked for, whatever bars a browser has, and has the focus as on a TV. */
  static async launch(
    path: string,
    width = 1920,
    height = 1080,
    agent = '',
    before = '',
  ): Promise<Browser> {
    const version = await major(path);
    const profile = await mkdtemp(join(tmpdir(), 'haus-screen-'));
    // The oldest let no page but a file open a file, and the package is one.
    const blank = join(profile, 'blank.html');
    await writeFile(blank, '<!doctype html>');
    const child = spawn(
      path,
      [
        ...(version >= FIRST_HEADLESS
          ? ['--headless']
          : ['--kiosk', `--window-size=${width},${height}`, '--window-position=0,0']),
        `--remote-debugging-port=${version >= FIRST_HEADLESS ? 0 : OLD_PORT}`,
        `--user-data-dir=${profile}`,
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-gpu',
        '--mute-audio',
        ...(agent ? [`--user-agent=${agent}`] : []),
        // The runners of CI allow no sandbox to an old browser. It opens only pages of this build.
        ...(process.env.CI ? ['--no-sandbox', '--disable-dev-shm-usage'] : []),
        version >= FIRST_HEADLESS ? 'about:blank' : pathToFileURL(blank).href,
      ],
      { stdio: ['ignore', 'ignore', 'pipe'] },
    );
    let says = '';
    child.stderr.on('data', (part) => (says = (says + String(part)).slice(-1500)));
    const stop = async () => {
      const gone = new Promise((done) => child.once('exit', done));
      if (child.exitCode === null && child.signalCode === null) {
        // A browser in a container ends only with a signal that is passed on.
        child.kill('SIGTERM');
        const late = setTimeout(() => child.kill('SIGKILL'), 5000);
        await gone;
        clearTimeout(late);
      }
      await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    };
    try {
      let port = '';
      for (let look = 0; look < 200 && !port && !child.signalCode; look++) {
        await wait(100);
        if (version < FIRST_HEADLESS) {
          const answer = await fetch(`http://127.0.0.1:${OLD_PORT}/json/list`).catch(() => null);
          port = answer?.ok ? String(OLD_PORT) : '';
          continue;
        }
        port =
          (await readFile(join(profile, 'DevToolsActivePort'), 'utf8').catch(() => '')).split(
            '\n',
          )[0] ?? '';
      }
      if (!port) throw new Error(`${path} did not start: ${child.signalCode ?? child.exitCode}.`);
      const ask = async (what: string): Promise<unknown> =>
        (await fetch(`http://127.0.0.1:${port}/json/${what}`)).json();
      const name = String(Reflect.get(Object(await ask('version')), 'Browser'));
      const pages = await ask('list');
      const page: unknown = Array.isArray(pages)
        ? pages.find((entry) => Reflect.get(Object(entry), 'type') === 'page')
        : undefined;
      // The oldest say where the channel is without the host.
      const channel = String(Reflect.get(Object(page), 'webSocketDebuggerUrl'));
      const where = channel.replace(/^ws:\/\/[^/]*/, `ws://127.0.0.1:${port}`);
      const socket = await DevToolsSocket.open(where);
      const browser = new Browser(socket, name, stop);
      await browser.send('Page.enable');
      await browser.send('Runtime.enable');
      browser.isOld = version < FIRST_HEADLESS;
      if (browser.isOld) await browser.may('Console.enable');
      if (before)
        await browser
          .send('Page.addScriptToEvaluateOnNewDocument', { source: before })
          .catch(() => browser.send('Page.addScriptToEvaluateOnLoad', { scriptSource: before }));
      await browser.may('Emulation.setFocusEmulationEnabled', { enabled: true });
      if (version >= FIRST_HEADLESS)
        await browser.send('Emulation.setDeviceMetricsOverride', {
          width,
          height,
          deviceScaleFactor: 1,
          mobile: false,
        });
      return browser;
    } catch (error) {
      await stop();
      const what = `${error instanceof Error ? error.message : JSON.stringify(error)} ${child.signalCode ?? ''}`;
      throw new Error(`${what}\n${says}`, { cause: error });
    }
  }

  private hear(message: {
    readonly id?: number;
    readonly result?: Fields;
    readonly error?: { readonly message: string };
    readonly method?: string;
    readonly params?: Fields;
  }): void {
    if (message.id !== undefined) {
      const waiting = this.asked.get(message.id);
      this.asked.delete(message.id);
      if (message.error) waiting?.fail(new Error(message.error.message));
      else waiting?.done(message.result ?? {});
    } else if (message.method === 'Runtime.exceptionThrown') {
      this.heard.push(JSON.stringify(message.params?.exceptionDetails).slice(0, 600));
    } else if (message.method === 'Console.messageAdded') {
      // The way of before Chromium 59. Later ones say the same again in the other way.
      const { level, text } = Object(message.params?.message);
      // The network and the policy are the hub's, and an old browser remarks on both.
      const remark = /^(Failed to (load|set)|Unrecognized Content-Security)/.test(String(text));
      if (level === 'error' && this.isOld && !remark) this.heard.push(String(text).slice(0, 600));
    } else if (message.method === 'Runtime.consoleAPICalled' && message.params?.type === 'error') {
      this.heard.push(JSON.stringify(message.params.args).slice(0, 600));
    }
  }

  send(method: string, params: Fields = {}): Promise<Fields> {
    if (this.closed) return Promise.reject(new Error('The page is closed.'));
    const id = ++this.last;
    return new Promise((done, fail) => {
      const late = setTimeout(() => {
        this.asked.delete(id);
        fail(new Error(`${method} got no answer.`));
      }, 20_000);
      const heard =
        <T>(tell: (value: T) => void) =>
        (value: T) => {
          clearTimeout(late);
          tell(value);
        };
      this.asked.set(id, { done: heard(done), fail: heard(fail) });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  /** Something that an old browser may not know, and can do without. */
  may = (method: string, params: Fields = {}): Promise<unknown> =>
    this.send(method, params).catch(() => undefined);

  async open(url: string): Promise<void> {
    await this.send('Page.navigate', { url });
  }

  async key({ name, code, again = false }: Key, down: boolean): Promise<void> {
    const types = code === 13 && !again;
    await this.send('Input.dispatchKeyEvent', {
      type: down ? (types ? 'keyDown' : 'rawKeyDown') : 'keyUp',
      key: name,
      windowsVirtualKeyCode: code,
      autoRepeat: again,
      ...(types && down ? { text: '\r' } : {}),
    });
  }

  async click(x: number, y: number): Promise<void> {
    for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased'])
      await this.send('Input.dispatchMouseEvent', {
        type,
        x,
        y,
        button: type === 'mouseMoved' ? 'none' : 'left',
        clickCount: type === 'mouseMoved' ? 0 : 1,
      });
  }

  async memory(): Promise<number | undefined> {
    await this.may('HeapProfiler.collectGarbage');
    // An old browser says it only in the page, and rounded.
    const { usedSize } = Object(await this.may('Runtime.getHeapUsage'));
    return Number(usedSize ?? (await this.text('performance.memory.usedJSHeapSize'))) || undefined;
  }

  complaints = async (): Promise<readonly string[]> => this.heard;

  /** What an expression is in the page. */
  async read<T>(expression: string, check: (value: unknown) => value is T): Promise<T> {
    const answer = await this.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
    });
    const value: unknown = Reflect.get(Object(answer.result), 'value');
    if (!check(value)) throw new Error(`${expression} is ${JSON.stringify(answer).slice(0, 400)}`);
    return value;
  }

  text = (expression: string): Promise<string> =>
    this.read(`String(${expression})`, (value) => typeof value === 'string');

  async picture(): Promise<Buffer> {
    // Chromium before 2015 cuts and squeezes its own pictures, so the display is asked.
    if (this.isOld && process.env.DISPLAY) {
      // It draws slowly there, and a photo in the middle of it has half of a line.
      await wait(700);
      const options = { encoding: 'buffer', maxBuffer: 64_000_000 } as const;
      const shot = promisify(execFile)('import', ['-window', 'root', 'png:-'], options);
      return (await shot).stdout;
    }
    const { data } = await this.send('Page.captureScreenshot', { format: 'png' });
    return Buffer.from(String(data), 'base64');
  }

  async close(): Promise<void> {
    this.socket.close();
    await this.stop();
  }
}
