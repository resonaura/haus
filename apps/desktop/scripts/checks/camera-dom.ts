/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join, resolve } from 'node:path';
import { _electron } from '@playwright/test';
import { createRequire } from 'node:module';
import type { ElectronApplication } from '@playwright/test';
const electron: unknown = createRequire(import.meta.url)('electron');
assert(typeof electron === 'string', 'Electron executable is unavailable.');

/** Production renderer in an isolated Electron demo window; no saved sessions or native hardware. */
const output = resolve(process.argv[2] ?? '/tmp/haus-camera-dom');
await mkdir(output, { recursive: true });
const root = resolve('out/renderer');
const index = await readFile(join(root, 'index.html'), 'utf8');
const presentation = await Bun.build({
  entrypoints: [resolve('scripts/checks/presentation.tsx')],
  target: 'browser',
  conditions: ['development'],
});
assert(presentation.success, 'Shared media fixture failed to bundle');
const fixtureScript = await presentation.outputs[0]?.text();
assert(fixtureScript);
const styles = [...index.matchAll(/<link[^>]+href="([^"]+\.css)"[^>]*>/g)]
  .map((match) => match[0])
  .join('\n');
const types: Readonly<Record<string, string>> = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.jpg': 'image/jpeg',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
};
const server = createServer((request, response) => {
  const name = new URL(request.url ?? '/', 'http://127.0.0.1').pathname;
  if (name === '/__presentation.js') {
    response.writeHead(200, { 'content-type': 'text/javascript' }).end(fixtureScript);
    return;
  }
  if (name === '/__presentation.html') {
    response
      .writeHead(200, { 'content-type': 'text/html' })
      .end(
        `<!doctype html><html><head>${styles}</head><body style="margin:0"><div id="root"></div><script type="module" src="/__presentation.js"></script></body></html>`,
      );
    return;
  }
  const path = resolve(root, '.' + (name === '/' ? '/index.html' : name));
  if (!path.startsWith(root + '/')) {
    response.writeHead(403).end();
    return;
  }
  void readFile(path).then(
    (data) =>
      response
        .writeHead(200, { 'content-type': types[extname(path)] ?? 'application/octet-stream' })
        .end(data),
    () => response.writeHead(404).end(),
  );
});
await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
const address = server.address();
assert(address && typeof address !== 'string');
const origin = `http://127.0.0.1:${address.port}/`;
const directory = await mkdtemp(join(tmpdir(), 'haus-camera-electron-'));
const entry = join(directory, 'main.cjs');
// A throwaway Electron entrypoint keeps the application's real main process and credentials out of this check.
await writeFile(
  entry,
  `const {app,BrowserWindow,session}=require('electron');
app.setPath('userData',${JSON.stringify(directory)});
app.whenReady().then(()=>{
session.defaultSession.setPermissionRequestHandler((_window,_permission,callback)=>callback(false));
session.defaultSession.webRequest.onBeforeRequest((details,callback)=>callback({cancel:!details.url.startsWith(${JSON.stringify(origin)})&&!details.url.startsWith('data:')}));
const window=new BrowserWindow({show:false,width:1280,height:900,webPreferences:{contextIsolation:true,nodeIntegration:false,sandbox:true}});
window.loadURL(${JSON.stringify(origin)});
});app.on('window-all-closed',()=>app.quit());`,
);
let app: ElectronApplication | undefined;
try {
  app = await _electron.launch({ executablePath: electron, args: [entry] });
  const page = await app.firstWindow();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.addInitScript(() => localStorage.setItem('haus.demoMode', '1'));
  await page.reload();
  await page.getByText('Welcome home.', { exact: true }).waitFor();
  await page
    .getByRole('button')
    .filter({ hasText: 'Preview' })
    .filter({ hasText: 'Living Room' })
    .click();
  const poster = page.locator('#camera-stage-snapshot');
  await poster.waitFor();
  await page.waitForFunction(() => {
    const image = document.getElementById('camera-stage-snapshot');
    return image instanceof HTMLImageElement && image.complete && image.naturalWidth > 0;
  });
  await page.screenshot({ path: join(output, 'camera.png') });
  const timeline = page.locator('.camera-timeline');
  assert.match(await timeline.evaluate((node) => getComputedStyle(node).backdropFilter), /blur\(/);
  await page.getByRole('button', { name: 'Camera settings', exact: true }).click();
  const panel = page.locator('.camera-settings-drawer');
  await panel.waitFor();
  await panel.getByText('Viewing & recording', { exact: true }).waitFor();
  await panel.evaluate(async (node) => {
    await new Promise<void>((ready) =>
      requestAnimationFrame(() => requestAnimationFrame(() => ready())),
    );
    await Promise.all(
      node
        .getAnimations({ subtree: true })
        .filter((animation) => animation.effect?.getTiming().iterations !== Infinity)
        .map((animation) => animation.finished),
    );
  });
  const heading = await panel
    .getByRole('heading', { name: 'Camera settings', exact: true })
    .boundingBox();
  const panelBounds = await panel.boundingBox();
  assert(
    heading &&
      panelBounds &&
      heading.y >= panelBounds.y &&
      heading.y + heading.height <= panelBounds.y + panelBounds.height,
    'The camera settings heading is clipped.',
  );
  assert.match(await panel.evaluate((node) => getComputedStyle(node).backdropFilter), /blur\(/);
  await page.screenshot({ path: join(output, 'settings.png') });
  await page.getByRole('button', { name: 'Camera settings', exact: true }).click();
  await panel.waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: 'Choose recording date', exact: true }).click();
  const calendar = page.locator('#camera-calendar-popover');
  await calendar.waitFor();
  assert.match(await calendar.evaluate((node) => getComputedStyle(node).backdropFilter), /blur\(/);
  const day = calendar.getByRole('button', { name: /^\d{4}-\d{2}-\d{2}$/ }).first();
  const dayStyle = await day.evaluate((node) => {
    const style = getComputedStyle(node);
    return {
      width: node.getBoundingClientRect().width,
      height: node.getBoundingClientRect().height,
      radius: style.borderTopLeftRadius,
    };
  });
  assert.equal(dayStyle.width, dayStyle.height, 'Recording calendar days are not circular');
  assert.equal(dayStyle.radius, '16px');
  await page.screenshot({ path: join(output, 'calendar.png') });
  await page.keyboard.press('Escape');
  await calendar.waitFor({ state: 'hidden' });
  await page.goto(`${origin}__presentation.html`);
  await page.waitForFunction(() => document.documentElement.dataset.fixtureReady === 'true');
  const media = page.locator('#fixture-video'),
    frame = page.locator('#fixture-video-frame');
  await page.waitForFunction(
    () =>
      document.querySelector('#fixture-video-frame') &&
      new DOMMatrix(getComputedStyle(document.querySelector('#fixture-video-frame')!).transform)
        .a === 1,
  );
  const bounds = await media.boundingBox();
  assert(
    bounds && bounds.x === 0 && bounds.y === 0 && bounds.width === 640 && bounds.height === 400,
    'Live and recording media must use the complete stage',
  );
  await page.evaluate(() => window.postMessage({ fill: true }, '*'));
  await page.waitForFunction(
    () =>
      new DOMMatrix(getComputedStyle(document.getElementById('fixture-video-frame')!).transform).a >
      2.8,
  );
  await page.evaluate(() => window.postMessage({ fill: false }, '*'));
  await page.waitForFunction(() => {
    const scale = new DOMMatrix(
      getComputedStyle(document.getElementById('fixture-video-frame')!).transform,
    ).a;
    return scale > 1.05 && scale < 2.7;
  });
  await page.waitForFunction(
    () =>
      new DOMMatrix(getComputedStyle(document.getElementById('fixture-video-frame')!).transform)
        .a === 1,
  );
  assert.match(await frame.evaluate((node) => getComputedStyle(node).transition), /transform/);
  await page.evaluate(() => window.postMessage({ loading: true, blue: true }, '*'));
  await page.waitForFunction(
    () =>
      getComputedStyle(document.getElementById('camera-stage-picture')!).filter === 'blur(12px)',
  );
  await page.waitForFunction(() => {
    const canvas = document.querySelector('canvas');
    return (
      canvas instanceof HTMLCanvasElement &&
      (canvas.getContext('2d')?.getImageData(32, 18, 1, 1).data[2] ?? 0) > 245
    );
  });
  await page.screenshot({ path: join(output, 'media-loading.png') });
  await page.evaluate(() => window.postMessage({ loading: false, fill: true }, '*'));
  await page.waitForFunction(
    () =>
      new DOMMatrix(getComputedStyle(document.getElementById('fixture-video-frame')!).transform).a >
      2.8,
  );
  await page.evaluate(() => window.postMessage({ landscape: true }, '*'));
  await page.waitForFunction(() => {
    const el = document.getElementById('fixture-video');
    return el instanceof HTMLVideoElement && el.videoWidth === 160;
  });
  const changed = await frame.evaluate((node) => ({
    scale: new DOMMatrix(getComputedStyle(node).transform).a,
    duration: getComputedStyle(node).transitionDuration,
  }));
  assert(
    Math.abs(changed.scale - 400 / 360) < 0.01 &&
      changed.duration.split(',').every((value) => parseFloat(value) === 0),
    'Learning new source dimensions replayed a zoom animation',
  );
  await page.screenshot({ path: join(output, 'media-cover.png') });
  assert.deepEqual(errors, []);
  console.log(
    `PASS Electron snapshot/settings, circular calendar, popup/timeline backdrop, Escape, full-stage video, smooth Fill, loading blur, dynamic ambilight and no metadata zoom. ${output}.`,
  );
} finally {
  await app?.close();
  await new Promise<void>((ready, reject) =>
    server.close((error) => (error ? reject(error) : ready())),
  );
  await rm(directory, { recursive: true, force: true });
}
