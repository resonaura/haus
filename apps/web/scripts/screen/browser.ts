/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

type Fields = Readonly<Record<string, unknown>>;

export const wait = (ms: number) => new Promise<void>((done) => void setTimeout(done, ms));

/**
 * A browser over its DevTools protocol. Playwright speaks only to the browsers of today, and this
 * has to speak to Chromium 85 as well, so it uses nothing newer than that.
 */
export class Browser {
  private last = 0;
  private readonly open = new Map<
    number,
    { done(value: Fields): void; fail(error: Error): void }
  >();
  /** What the page complained about. */
  readonly complaints: string[] = [];
  closed = false;

  private readonly socket: WebSocket;
  readonly name: string;
  private readonly stop: () => Promise<void>;

  private constructor(socket: WebSocket, name: string, stop: () => Promise<void>) {
    this.socket = socket;
    this.name = name;
    this.stop = stop;
    socket.addEventListener('message', ({ data }) => this.hear(JSON.parse(String(data))));
    socket.addEventListener('close', () => {
      this.closed = true;
      for (const { fail } of this.open.values()) fail(new Error('The page is closed.'));
      this.open.clear();
    });
  }

  /** The page is as big as asked for, whatever bars a browser has, and has the focus as on a TV. */
  static async launch(path: string, width = 1920, height = 1080): Promise<Browser> {
    const profile = await mkdtemp(join(tmpdir(), 'haus-screen-'));
    const child = spawn(
      path,
      [
        '--headless',
        '--remote-debugging-port=0',
        `--user-data-dir=${profile}`,
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-gpu',
        '--mute-audio',
        // The runners of CI allow no sandbox to an old browser. It opens only pages of this build.
        ...(process.env.CI ? ['--no-sandbox', '--disable-dev-shm-usage'] : []),
        'about:blank',
      ],
      { stdio: 'ignore' },
    );
    const stop = async () => {
      const gone = new Promise((done) => child.once('exit', done));
      if (child.exitCode === null) {
        child.kill('SIGKILL');
        await gone;
      }
      await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    };
    try {
      let port = '';
      for (let look = 0; look < 100 && !port; look++) {
        await wait(100);
        port =
          (await readFile(join(profile, 'DevToolsActivePort'), 'utf8').catch(() => '')).split(
            '\n',
          )[0] ?? '';
      }
      if (!port) throw new Error(`${path} did not start.`);
      const ask = async (what: string): Promise<unknown> =>
        (await fetch(`http://127.0.0.1:${port}/json/${what}`)).json();
      const version = String(Reflect.get(Object(await ask('version')), 'Browser'));
      const pages = await ask('list');
      const page: unknown = Array.isArray(pages)
        ? pages.find((entry) => Reflect.get(Object(entry), 'type') === 'page')
        : undefined;
      const socket = new WebSocket(String(Reflect.get(Object(page), 'webSocketDebuggerUrl')));
      await new Promise((done, fail) => {
        socket.addEventListener('open', done, { once: true });
        socket.addEventListener('error', fail, { once: true });
      });
      const browser = new Browser(socket, version, stop);
      await browser.send('Page.enable');
      await browser.send('Runtime.enable');
      await browser.send('Emulation.setFocusEmulationEnabled', { enabled: true });
      await browser.send('Emulation.setDeviceMetricsOverride', {
        width,
        height,
        deviceScaleFactor: 1,
        mobile: false,
      });
      return browser;
    } catch (error) {
      await stop();
      throw error;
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
      const waiting = this.open.get(message.id);
      this.open.delete(message.id);
      if (message.error) waiting?.fail(new Error(message.error.message));
      else waiting?.done(message.result ?? {});
    } else if (message.method === 'Runtime.exceptionThrown') {
      this.complaints.push(JSON.stringify(message.params?.exceptionDetails).slice(0, 600));
    } else if (message.method === 'Runtime.consoleAPICalled' && message.params?.type === 'error') {
      this.complaints.push(JSON.stringify(message.params.args).slice(0, 600));
    }
  }

  send(method: string, params: Fields = {}): Promise<Fields> {
    const id = ++this.last;
    return new Promise((done, fail) => {
      this.open.set(id, { done, fail });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  /** What an expression is in the page. */
  async read<T>(expression: string, check: (value: unknown) => value is T): Promise<T> {
    const answer = await this.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    const value: unknown = Reflect.get(Object(answer.result), 'value');
    if (!check(value)) throw new Error(`${expression} is ${JSON.stringify(answer).slice(0, 400)}`);
    return value;
  }

  text = (expression: string): Promise<string> =>
    this.read(`String(${expression})`, (value) => typeof value === 'string');

  async picture(): Promise<Buffer> {
    const { data } = await this.send('Page.captureScreenshot', { format: 'png' });
    return Buffer.from(String(data), 'base64');
  }

  async close(): Promise<void> {
    this.socket.close();
    await this.stop();
  }
}
