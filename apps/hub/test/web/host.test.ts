/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createNestApp } from '../../src/nest.js';
import { openHubWebListeners } from '../../src/http/web-listener.js';

describe('Hub hardened static web hosting', () => {
  let rootDir: string;
  let webDir: string;
  let app: INestApplication;
  let origin: string;

  beforeAll(async () => {
    rootDir = mkdtempSync(join(tmpdir(), 'haus-web-host-test-'));
    webDir = join(rootDir, 'web-dist');
    mkdirSync(join(webDir, 'assets'), { recursive: true });
    writeFileSync(
      join(webDir, 'index.html'),
      '<!doctype html><html><head><title>Haus Web Fixture</title></head><body><div id="root"></div></body></html>',
    );
    writeFileSync(join(webDir, 'assets', 'bundle-abc123.js'), 'console.log("haus");');
    writeFileSync(join(webDir, '.env'), 'SECRET=should_never_be_served');
    writeFileSync(join(rootDir, 'outside-secret.txt'), 'OUTSIDE_SECRET');
    symlinkSync(join(rootDir, 'outside-secret.txt'), join(webDir, 'escape-link.txt'));

    app = await createNestApp({
      dataDirectory: join(rootDir, 'data'),
      webDirectory: webDir,
    });
    await app.listen(0, '127.0.0.1');
    const address = app.getHttpServer().address();
    const port = typeof address === 'object' && address ? address.port : 0;
    origin = `http://127.0.0.1:${port}`;
  });

  afterAll(async () => {
    await app.close();
    rmSync(rootDir, { recursive: true, force: true });
  });

  it('serves index.html with strict CSP, security headers, and no-store caching', async () => {
    const res = await fetch(`${origin}/`, { headers: { Accept: 'text/html' } });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/html');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('x-frame-options')).toBe('DENY');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
    expect(res.headers.get('cross-origin-opener-policy')).toBe('same-origin');
    expect(res.headers.get('cross-origin-resource-policy')).toBe('same-origin');

    const csp = res.headers.get('content-security-policy') ?? '';
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain(`connect-src 'self' ws://${new URL(origin).host}`);

    const html = await res.text();
    expect(html).toContain('Haus Web Fixture');
  });

  it('serves hashed assets with immutable caching and returns 404 for missing asset files', async () => {
    const assetRes = await fetch(`${origin}/assets/bundle-abc123.js`);
    expect(assetRes.status).toBe(200);
    expect(assetRes.headers.get('content-type')).toContain('application/javascript');
    expect(assetRes.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    expect(await assetRes.text()).toContain('haus');

    const missingAsset = await fetch(`${origin}/assets/does-not-exist.js`, {
      headers: { Accept: '*/*' },
    });
    expect(missingAsset.status).toBe(404);
    expect(missingAsset.headers.get('content-type')).not.toContain('text/html');
  });

  it('serves SPA fallback for client routes without shadowing Hub API or health routes', async () => {
    const spaRes = await fetch(`${origin}/rooms/living-room`, {
      headers: { Accept: 'text/html' },
    });
    expect(spaRes.status).toBe(200);
    expect(spaRes.headers.get('cache-control')).toBe('no-store');
    expect(await spaRes.text()).toContain('Haus Web Fixture');

    const healthRes = await fetch(`${origin}/health`, { headers: { Accept: 'text/html' } });
    expect(healthRes.status).toBe(200);
    expect(healthRes.headers.get('content-type')).toContain('application/json');

    const statusRes = await fetch(`${origin}/api/web/auth/status`, {
      headers: { Accept: 'text/html', 'X-Haus-Client': '1' },
    });
    expect(statusRes.status).toBe(200);
    expect(statusRes.headers.get('content-type')).toContain('application/json');
  });

  it('blocks path traversal, dotfiles, and symlink escapes', async () => {
    for (const badPath of [
      '/%2e%2e/outside-secret.txt',
      '/..%2foutside-secret.txt',
      '/.env',
      '/escape-link.txt',
    ]) {
      const res = await fetch(`${origin}${badPath}`);
      expect(res.status, `Path ${badPath} must be blocked`).toBe(404);
      const body = await res.text();
      expect(body).not.toContain('SECRET');
    }
  });

  it('forwards dedicated Hub web listener port directly onto the Hub Fastify server', async () => {
    const httpServer = app.getHttpServer();
    const bound = httpServer.address();
    const primaryPort = typeof bound === 'object' && bound ? bound.port : 0;
    const altPort = primaryPort + 101;
    const listeners = await openHubWebListeners(httpServer, {
      address: '127.0.0.1',
      httpPort: primaryPort,
      env: { HAUS_WEB_PORT: String(altPort) },
    });
    expect(listeners?.ports).toEqual([altPort]);
    try {
      const altOrigin = `http://127.0.0.1:${altPort}`;
      const htmlRes = await fetch(`${altOrigin}/`, { headers: { Accept: 'text/html' } });
      expect(htmlRes.status).toBe(200);
      expect(await htmlRes.text()).toContain('Haus Web Fixture');
      expect(htmlRes.headers.get('content-security-policy')).toContain(
        `connect-src 'self' ws://127.0.0.1:${altPort}`,
      );

      const statusRes = await fetch(`${altOrigin}/api/web/auth/status`, {
        headers: { 'X-Haus-Client': '1' },
      });
      expect(statusRes.status).toBe(200);
    } finally {
      await listeners?.close();
    }
  });
});
