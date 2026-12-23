/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';

const TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.jpg': 'image/jpeg',
  '.png': 'image/png',
};

/** Shown on the phone of somebody who is already in the home. */
export const PHONE_CODE = '1A2B3C4D';

/**
 * Stands in for a hub up to its door: it serves the pages with the hub's own rules for content and
 * answers the pairing that browsers have. It has no home behind it.
 */
export async function openStandIn(folder: string) {
  const attempts: { readonly code: string; readonly name: string }[] = [];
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
      const hub = {
        hubId: 'stand-in',
        homeId: 'home',
        name: 'Stand-in',
        homeName: 'Our home',
        onboarded: true,
      };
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
        let text = '';
        for await (const part of request) text += String(part);
        const body = Object(JSON.parse(text));
        attempts.push({ code: String(body.challengeCode), name: String(body.clientName) });
        return answer(401, { error: 'invalid_pairing_code' });
      }
      const file = normalize(path);
      try {
        const bytes = await readFile(join(folder, file));
        response.writeHead(200, {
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
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}
