/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { spawn } from 'node:child_process';
import { mkdtemp } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { wait, type Key, type Screen } from './browser.ts';

/** The codes that Qt has for the keys that are no letters. */
const QT: Readonly<Record<number, number>> = {
  13: 16777220,
  27: 16777216,
  37: 16777234,
  38: 16777235,
  39: 16777236,
  40: 16777237,
};

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const bound = server.address();
  await new Promise((done) => server.close(done));
  if (!bound || typeof bound === 'string') throw new Error('There is no free port.');
  return bound.port;
}

/** WebKit 538 of 2014, as PhantomJS 2.1 has it. LG's apps of 2015 and Samsung's of 2015 use one like it. */
export class Phantom implements Screen {
  readonly name: string;
  private readonly port: number;

  private constructor(port: number, name: string) {
    this.port = port;
    this.name = name;
  }

  static async launch(
    path: string,
    width: number,
    height: number,
    agent: string,
    before = '',
  ): Promise<Screen> {
    const port = await freePort();
    const script = join(import.meta.dirname, 'phantom.js');
    // All of them would otherwise share what a page keeps.
    const store = await mkdtemp(join(tmpdir(), 'haus-phantom-'));
    const args = [`--local-storage-path=${store}`, script, port, width, height, agent, before].map(
      String,
    );
    // PhantomJS 2 stops at the settings of a newer OpenSSL, which it does not know.
    const env = { ...process.env, OPENSSL_CONF: '/dev/null' };
    const child = spawn(path, args, { stdio: 'ignore', env });
    const phantom = new Phantom(port, 'PhantomJS');
    for (let look = 0; look < 100; look++) {
      await wait(100);
      if (child.exitCode !== null) break;
      if (await phantom.ask({ act: 'complaints' }).catch(() => '')) return phantom;
    }
    child.kill('SIGKILL');
    throw new Error(`${path} did not start.`);
  }

  private async ask(what: object): Promise<string> {
    const answer = await fetch(`http://127.0.0.1:${this.port}/`, {
      method: 'POST',
      body: JSON.stringify(what),
    });
    const text = await answer.text();
    if (!answer.ok) throw new Error(text);
    return text;
  }

  async open(url: string): Promise<void> {
    await this.ask({ act: 'open', url });
  }

  async read<T>(expression: string, check: (value: unknown) => value is T): Promise<T> {
    const text = await this.ask({ act: 'read', text: expression });
    const value: unknown = JSON.parse(text === 'null' || text === '' ? 'null' : text);
    if (!check(value)) throw new Error(`${expression} is ${text}`);
    return value;
  }

  text = (expression: string): Promise<string> =>
    this.read(`String(${expression})`, (value) => typeof value === 'string');

  async key({ code }: Key, down: boolean): Promise<void> {
    const qt = QT[code];
    if (!qt) {
      // Qt has no key with the number that a TV gives to Back, so the page gets the event itself.
      await this.text(`(function () {
        var event = document.createEvent('Event');
        event.initEvent('${down ? 'keydown' : 'keyup'}', true, true);
        event.keyCode = ${code};
        (document.activeElement || document.body).dispatchEvent(event);
      })()`);
      return;
    }
    await this.ask({ act: 'key', type: down ? 'keydown' : 'keyup', code: qt });
  }

  async click(x: number, y: number): Promise<void> {
    await this.ask({ act: 'click', x, y });
  }

  /** WebKit tells nothing about it. */
  memory = async (): Promise<undefined> => undefined;

  picture = async (): Promise<Buffer> => Buffer.from(await this.ask({ act: 'picture' }), 'base64');

  async complaints(): Promise<readonly string[]> {
    const said: string[] = JSON.parse(await this.ask({ act: 'complaints' }));
    const started = (await this.text('typeof window.hausStyle')) === 'function';
    if (!started) return [...said, await this.ask({ act: 'why' }).catch(String)];
    const drawn = await this.text("document.getElementById('root').children.length");
    return drawn === '0' ? [...said, await this.clocks()] : said;
  }

  /** A page that stays empty in silence waits for something. This tells which clocks go. */
  private async clocks(): Promise<string> {
    await this.text(`(function () {
      var went = (window.hausWent = []);
      var go = function (name, start) {
        try { start(function () { went.push(name); }); } catch (error) { went.push(name + ': ' + error); }
      };
      go('timeout', function (done) { setTimeout(done, 0); });
      go('immediate', function (done) { setImmediate(done); });
      go('frame', function (done) { requestAnimationFrame(done); });
      go('promise', function (done) { Promise.resolve().then(done); });
      go('microtask', function (done) { queueMicrotask(done); });
      go('channel', function (done) {
        var channel = new MessageChannel();
        channel.port1.onmessage = done;
        channel.port2.postMessage(null);
      });
    })()`);
    await wait(600);
    const said = await this.ask({ act: 'said' });
    const work = await this.text(
      `(function () {
      var root = document.getElementById('root');
      var name = Object.keys(root).filter(function (key) { return /^__reactContainer/.test(key); })[0];
      if (!name) return 'React never got the page';
      var state = root[name].stateNode;
      var node = state.callbackNode;
      var told = 'pending ' + state.pendingLanes + ', suspended ' + state.suspendedLanes + ', drawn ' + !!state.current.child;
      if (!node || !node.callback) return told + ', and no work is planned';
      try { node.callback(true); return told + ', work done by hand: ' + root.children.length; }
      catch (error) { return told + ', ' + error + ' ' + String(error.stack).slice(0, 900); }
    })()`,
    ).catch(String);
    const again = await this.ask({ act: 'why' }).catch(String);
    return `went: ${await this.text('window.hausWent.join()')}. Said: ${said}. React: ${work}. Again: ${again}`;
  }

  async close(): Promise<void> {
    await this.ask({ act: 'close' }).catch(() => undefined);
  }
}
