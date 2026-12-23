/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { makeHome, obey } from './home.ts';

const TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.jpg': 'image/jpeg',
  '.png': 'image/png',
};

/** Shown on the phone of somebody who is already in the home. */
export const PHONE_CODE = '1A2B3C4D';

/**
 * Stands in for a hub up to its door: it serves the pages with the hub's own rules for content and
 * answers the pairing that browsers have. With `lets` a right code leads into a small home, and
 * every request has to carry what the hub asks of a browser.
 */
export async function openStandIn(folder: string, lets = false) {
  const attempts: { readonly code: string; readonly name: string }[] = [];
  /** What the home was told to do, as it came. */
  const told: unknown[] = [];
  /** What the hub would have refused. */
  const refused: string[] = [];
  const home = makeHome();
  let inside = false;
  const server = createServer((request, response) => {
    void (async () => {
      const path = new URL(request.url ?? '/', 'http://hub').pathname;
      const answer = (status: number, body: unknown) => {
        response.writeHead(status, {
          'content-type': 'application/json',
          'access-control-allow-origin': '*',
        });
        response.end(JSON.stringify(body));
      };
      const read = async (): Promise<Record<string, unknown>> => {
        let text = '';
        for await (const part of request) text += String(part);
        return Object(JSON.parse(text || '{}'));
      };
      const hub = {
        hubId: 'stand-in',
        homeId: 'home',
        name: 'Stand-in',
        homeName: 'Our home',
        onboarded: true,
      };
      const { headers, method } = request;
      if (lets && path.startsWith('/api/')) {
        const own = headers.origin === `http://${headers.host}`;
        const proven = headers['x-haus-csrf'] === 'stand-in' || path.endsWith('/challenge');
        const allowed = headers['x-haus-client'] === '1' && (method === 'GET' || (own && proven));
        const known = inside && headers.cookie?.includes('haus=one');
        if (!allowed) refused.push(`${method} ${path} ${JSON.stringify(headers)}`);
        if (!allowed) return answer(403, { error: 'csrf_required' });
        if (!path.startsWith('/api/web/auth/') && !known)
          return answer(401, { error: 'unauthorized' });
        if (path === '/api/devices') return answer(200, { devices: home.devices });
        if (path === '/api/rooms') return answer(200, { rooms: home.rooms });
        if (path === '/api/scenes') return answer(200, { scenes: home.scenes });
        if (path === '/api/states') return answer(200, { states: home.states });
        if (path === '/api/web/auth/status' && known)
          return answer(200, { authenticated: true, hub, csrfToken: 'stand-in' });
        if (path === '/api/web/auth/logout') inside = false;
        if (path === '/api/web/auth/logout') return answer(200, { loggedOut: true });
        if (/^\/api\/(devices|scenes)\//.test(path)) {
          const body = await read();
          told.push(path.startsWith('/api/scenes/') ? path : body);
          if (path.startsWith('/api/devices/')) obey(home, body);
          return answer(201, { status: 'accepted' });
        }
      }
      if (path === '/health') return answer(200, { status: 'ok' });
      if (path === '/api/web/auth/status')
        return answer(200, { authenticated: false, hub, transport: { secure: false } });
      if (path === '/api/web/auth/challenge' && request.method === 'POST')
        return answer(201, {
          pairingSessionId: 'one',
          hub,
          expiresAt: Date.now() + 300_000,
          firstOnboarding: false,
          csrfToken: 'stand-in',
        });
      if (path === '/api/web/auth/cancel') return answer(200, { cancelled: true });
      if (path === '/api/web/auth/complete') {
        const body = await read();
        attempts.push({ code: String(body.challengeCode), name: String(body.clientName) });
        if (!lets || body.challengeCode !== PHONE_CODE)
          return answer(401, { error: 'invalid_pairing_code' });
        inside = true;
        response.setHeader('set-cookie', 'haus=one; Path=/; HttpOnly; SameSite=Strict');
        return answer(201, { session: {}, hub, csrfToken: 'stand-in' });
      }
      const file = normalize(path);
      try {
        const bytes = await readFile(join(folder, file));
        response.writeHead(200, {
          'x-content-type-options': 'nosniff',
          'content-type': TYPES[extname(file)] ?? 'application/octet-stream',
          'content-security-policy':
            "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; font-src 'self' data:; connect-src 'self'; worker-src 'self' blob:; object-src 'none'",
        });
        response.end(bytes);
      } catch {
        answer(404, { error: 'not_found' });
      }
    })().catch(() => response.destroy());
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const bound = server.address();
  if (!bound || typeof bound === 'string') throw new Error('The stand-in has no port.');
  return {
    address: `127.0.0.1:${bound.port}`,
    origin: `http://127.0.0.1:${bound.port}`,
    attempts,
    told,
    refused,
    states: home.states,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}
