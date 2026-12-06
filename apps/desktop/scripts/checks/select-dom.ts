/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron, type ElectronApplication } from '@playwright/test';

const electron: unknown = createRequire(import.meta.url)('electron');
assert(typeof electron === 'string');
const bundle = await Bun.build({
  entrypoints: [resolve('scripts/checks/select-entry.tsx')],
  target: 'browser',
  conditions: ['development'],
});
assert(bundle.success, 'Select fixture must bundle');
const script = await bundle.outputs[0]?.text();
assert(script);
const index = await readFile(resolve('out/renderer/index.html'), 'utf8');
const styles = [...index.matchAll(/<link[^>]+href="([^"]+\.css)"[^>]*>/g)]
  .map((match) => match[0])
  .join('\n');
const server = createServer((request, response) => {
  const path = new URL(request.url ?? '/', 'http://fixture.invalid').pathname;
  if (path === '/fixture.js')
    response.writeHead(200, { 'content-type': 'text/javascript' }).end(script);
  else if (path.startsWith('/assets/') && !path.includes('..'))
    void readFile(resolve('out/renderer', '.' + path)).then(
      (data) =>
        response
          .writeHead(200, {
            'content-type': path.endsWith('.css') ? 'text/css' : 'application/octet-stream',
          })
          .end(data),
      () => response.writeHead(404).end(),
    );
  else
    response
      .writeHead(200, { 'content-type': 'text/html' })
      .end(
        `<!doctype html><html><head>${styles}</head><body style="margin:24px"><div id="root"></div><script type="module" src="/fixture.js"></script></body></html>`,
      );
});
await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
const address = server.address();
assert(address && typeof address !== 'string');
const origin = `http://127.0.0.1:${address.port}/`;
const directory = await mkdtemp(join(tmpdir(), 'haus-select-dom-'));
const entry = join(directory, 'main.cjs');
await writeFile(
  entry,
  `const {app,BrowserWindow,session}=require('electron');app.setPath('userData',${JSON.stringify(directory)});app.whenReady().then(()=>{session.defaultSession.webRequest.onBeforeRequest((d,done)=>done({cancel:!d.url.startsWith(${JSON.stringify(origin)})&&!d.url.startsWith('data:')}));const w=new BrowserWindow({show:false,width:900,height:700,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false}});w.loadURL(${JSON.stringify(origin)});});app.on('window-all-closed',()=>app.quit());`,
);
let app: ElectronApplication | undefined;
try {
  app = await _electron.launch({ executablePath: electron, args: [entry] });
  const page = await app.firstWindow();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.locator('#single').waitFor();
  await page.locator('#single').focus();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  assert.equal(
    await page.locator('#single-form').inputValue(),
    'miku',
    'Keyboard must skip disabled option',
  );
  await page.locator('#single-popover').waitFor({ state: 'hidden' });
  for (let i = 0; i < 8; i++) {
    await page.waitForTimeout(340);
    await page.locator('#single').click();
    await page.locator('#single-opt-auto').waitFor();
    await page.evaluate(() => document.getElementById('revision')?.click());
    assert.equal(await page.locator('#single-form').inputValue(), 'miku');
    await page.keyboard.press('Escape');
    await page.locator('#single-popover').waitFor({ state: 'hidden' });
  }
  await page.waitForTimeout(340);
  await page.locator('#single').click();
  await page.evaluate(() => document.getElementById('pending')?.click());
  await page.locator('#single-popover').waitFor({ state: 'hidden' });
  assert(await page.locator('#single').isDisabled());
  await page.locator('#pending').click();
  assert(await page.locator('#single').isEnabled(), 'Pointer activation must reach the kit Button');
  await page.locator('#many').click();
  await page.locator('#many-opt-auto').click();
  await page.locator('#many-opt-miku').click();
  assert.equal(
    await page.evaluate(() => document.activeElement?.id),
    'many',
    'Multi-select must retain keyboard focus',
  );
  assert(await page.locator('#many-popover').isVisible());
  assert(await page.locator('#many-opt-offline').isDisabled());
  const formValues = () =>
    page.evaluate(() => {
      const form = document.getElementById('fixture-form');
      if (!(form instanceof HTMLFormElement)) throw Error('Missing form');
      return new FormData(form).getAll('processors');
    });
  assert.deepEqual(await formValues(), ['auto', 'miku']);
  await page.locator('#many-opt-auto').click();
  assert.deepEqual(await formValues(), ['miku']);
  await page.keyboard.press('Escape');
  await page.locator('#many-popover').waitFor({ state: 'hidden' });
  await page.locator('#uncontrolled').click();
  await page.locator('#uncontrolled-opt-auto').click();
  await page.locator('#uncontrolled-popover').waitFor({ state: 'hidden' });
  assert.equal(await page.locator('#uncontrolled-form').inputValue(), 'auto');
  await page.evaluate(() =>
    document
      .getElementById('fixture-form')
      ?.addEventListener('reset', (event) => event.preventDefault(), { once: true }),
  );
  await page.locator('#reset-picker').click();
  await page.evaluate(
    () =>
      new Promise<void>((ready) =>
        requestAnimationFrame(() => requestAnimationFrame(() => ready())),
      ),
  );
  assert.equal(
    await page.locator('#uncontrolled-form').inputValue(),
    'auto',
    'Cancelled reset must preserve the selection',
  );
  await page.locator('#reset-picker').click();
  await page.waitForFunction(() => {
    const input = document.getElementById('uncontrolled-form');
    return input instanceof HTMLSelectElement && input.value === 'miku';
  });
  assert.equal(
    await page.locator('#uncontrolled-form').inputValue(),
    'miku',
    'Form reset must restore the default picker value',
  );
  assert.deepEqual(await formValues(), []);
  assert.equal(
    await page
      .locator('#many-form')
      .evaluate((node) => node instanceof HTMLSelectElement && node.checkValidity()),
    false,
  );
  assert.deepEqual(errors, []);
  console.log(
    'PASS Electron kit Select: keyboard, disabled, repeated open, parent updates, multi-value FormData, reset, required',
  );
} finally {
  await app?.close();
  server.close();
  await rm(directory, { recursive: true, force: true });
}
