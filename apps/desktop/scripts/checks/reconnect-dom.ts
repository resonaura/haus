/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, extname } from 'node:path';
import { _electron, type ElectronApplication } from '@playwright/test';
const electron: unknown = createRequire(import.meta.url)('electron');
assert(typeof electron === 'string');
const output = resolve(process.argv[2] ?? '/tmp/haus-reconnect-electron');
await mkdir(output, { recursive: true });
const bundle = await Bun.build({
  entrypoints: [resolve('scripts/checks/reconnect-entry.tsx')],
  target: 'browser',
  conditions: ['development'],
});
assert(bundle.success, 'Reconnect DOM fixture did not build');
const script = await bundle.outputs[0]?.text();
assert(script);
const assets = resolve('out/renderer');
const html = await readFile(join(assets, 'index.html'), 'utf8');
const styles = [...html.matchAll(/<link[^>]+href="([^"]+\.css)"[^>]*>/g)]
  .map((match) => match[0])
  .join('\n');
const server = createServer((request, response) => {
  if (request.url === '/fixture.js')
    response.writeHead(200, { 'content-type': 'text/javascript' }).end(script);
  else if (request.url?.startsWith('/assets/')) {
    const path = resolve(assets, '.' + new URL(request.url, 'http://fixture.invalid').pathname);
    if (!path.startsWith(assets + '/')) {
      response.writeHead(403).end();
      return;
    }
    void readFile(path).then(
      (bytes) =>
        response
          .writeHead(200, {
            'content-type':
              extname(path) === '.css'
                ? 'text/css'
                : extname(path) === '.woff2'
                  ? 'font/woff2'
                  : 'application/octet-stream',
          })
          .end(bytes),
      () => response.writeHead(404).end(),
    );
  } else
    response
      .writeHead(200, { 'content-type': 'text/html' })
      .end(
        `<!doctype html><html data-theme="dark"><head>${styles}<style>html,body,#root{height:100%;width:100%;margin:0}</style></head><body><div id="root"></div><script type="module" src="/fixture.js"></script></body></html>`,
      );
});
await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
const address = server.address();
assert(address && typeof address !== 'string');
const origin = `http://127.0.0.1:${address.port}/`,
  directory = await mkdtemp(join(tmpdir(), 'haus-reconnect-electron-')),
  entry = join(directory, 'main.cjs');
await writeFile(
  entry,
  `const {app,BrowserWindow,session}=require('electron');app.setPath('userData',${JSON.stringify(directory)});app.whenReady().then(()=>{session.defaultSession.setPermissionRequestHandler((_w,_p,done)=>done(false));session.defaultSession.webRequest.onBeforeRequest((details,done)=>done({cancel:!details.url.startsWith(${JSON.stringify(origin)})&&!details.url.startsWith('data:')}));const window=new BrowserWindow({show:false,width:800,height:640,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false}});window.loadURL(${JSON.stringify(origin)});});app.on('window-all-closed',()=>app.quit());`,
);
let app: ElectronApplication | undefined;
try {
  app = await _electron.launch({ executablePath: electron, args: [entry] });
  const page = await app.firstWindow();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.locator('#camera-reconnect-qr').waitFor();
  const offline = await page.locator('#camera-offline-panel').boundingBox();
  const viewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
  assert(offline);
  assert(
    Math.abs(offline.x + offline.width / 2 - viewport.width / 2) < 4,
    'Offline panel is not horizontally centered',
  );
  assert(
    Math.abs(offline.y + offline.height / 2 - viewport.height / 2) < 4,
    'Offline panel is not vertically centered',
  );
  await page.locator('#camera-reconnect-qr').click();
  const qr = page.locator('#camera-account-qr');
  await qr.waitFor();
  await page.waitForTimeout(500);
  await page.waitForFunction(() => {
    const qr = document.getElementById('camera-account-qr');
    if (!qr) return false;
    const rect = qr.getBoundingClientRect(),
      hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
    return rect.y >= 0 && rect.bottom <= innerHeight && hit !== null && qr.contains(hit);
  });
  await writeFile(
    join(output, 'layout.json'),
    JSON.stringify(
      await page.evaluate(() => {
        const rows: unknown[] = [];
        let element: Element | null = document.getElementById('camera-account-qr');
        while (element) {
          const css = getComputedStyle(element),
            rect = element.getBoundingClientRect();
          rows.push({
            tag: element.tagName,
            id: element.id,
            class: element.className,
            x: rect.x,
            y: rect.y,
            w: rect.width,
            h: rect.height,
            display: css.display,
            height: css.height,
            overflow: css.overflow,
            flex: css.flex,
            position: css.position,
          });
          element = element.parentElement;
        }
        return rows;
      }),
      null,
      2,
    ),
  );
  const bounds = await qr.boundingBox(),
    content = await page.locator('#camera-reconnect-content').boundingBox();
  assert(bounds && content);
  const width = await page.evaluate(() => innerWidth);
  assert(Math.abs(content.x + content.width / 2 - width / 2) < 4, 'DOM reconnect is not centered');
  const blurred = await page.evaluate(() =>
    Array.from(document.querySelectorAll('div')).some((element) =>
      getComputedStyle(element).backdropFilter.includes('blur'),
    ),
  );
  assert(blurred, 'Reconnect backdrop blur is missing');
  await page.screenshot({ path: join(output, 'reconnect.png') });
  await qr.screenshot({ path: join(output, 'qr.png') });
  await page.locator('#dialog-close').click();
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  const closedAt = await page.evaluate(() => window.reconnectFixture.calls.length);
  await page.waitForTimeout(2200);
  assert.equal(await page.evaluate(() => window.reconnectFixture.calls.length), closedAt);
  await page.locator('#camera-reconnect-qr').click();
  await qr.waitFor();
  await page.evaluate(() => {
    window.reconnectFixture.confirmed = true;
  });
  await page.waitForFunction(() => window.reconnectFixture.retries === 1);
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  assert.deepEqual(errors, []);
  console.log(
    `PASS shared Electron reconnect, centering, backdrop blur, QR and close cancellation. ${output}`,
  );
} finally {
  await app?.close();
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await rm(directory, { recursive: true, force: true });
}
