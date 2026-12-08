/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { isIncomingRequestSecure, readRequestHeader } from '../auth/web-cookie.js';

const RESERVED_PREFIXES = [
  '/api',
  '/health',
  '/cluster',
  '/v1',
  '/webhooks',
  '/ha',
  '/auth',
  '/ingress',
] as const;

const HOST_HEADER_RE = /^[a-z0-9.\-:[\]]+$/i;

const MIME_TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8',
};

const NOT_BUILT_HTML = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Haus Hub — Web UI Not Built</title>
  </head>
  <body>
    <main>
      <h1>Haus Web UI is not built</h1>
      <p>Build <code>@haus/web</code> or set <code>HAUS_WEB_DIR</code> to a built bundle directory.</p>
    </main>
  </body>
</html>
`;

export interface HubWebHostOptions {
  readonly webDirectory?: string;
}

function isReservedBackendPath(pathname: string): boolean {
  for (const prefix of RESERVED_PREFIXES) {
    if (pathname === prefix || pathname.startsWith(`${prefix}/`)) return true;
  }
  return false;
}

function hasDotSegment(pathname: string): boolean {
  return pathname.split('/').some((segment) => segment.startsWith('.') && segment.length > 0);
}

function isLikelyStaticAssetPath(pathname: string): boolean {
  if (pathname.startsWith('/assets/')) return true;
  const lastSegment = pathname.slice(pathname.lastIndexOf('/') + 1);
  return lastSegment.includes('.');
}

function defaultWebCandidates(explicitDir?: string): readonly string[] {
  const hubRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
  const candidates: string[] = [];
  if (explicitDir?.trim()) candidates.push(resolve(explicitDir.trim()));
  if (process.env.HAUS_WEB_DIR?.trim()) candidates.push(resolve(process.env.HAUS_WEB_DIR.trim()));
  candidates.push(resolve(hubRoot, 'dist/public'));
  candidates.push(resolve(hubRoot, '../web/dist'));
  return candidates;
}

export function resolveHubWebDirectory(explicitDir?: string): string | undefined {
  for (const dir of defaultWebCandidates(explicitDir)) {
    const indexPath = join(dir, 'index.html');
    if (existsSync(indexPath)) {
      try {
        return realpathSync(dir);
      } catch {
        return dir;
      }
    }
  }
  return undefined;
}

function buildContentSecurityPolicy(req: FastifyRequest): string {
  const secure = isIncomingRequestSecure(req.raw);
  const host = readRequestHeader(req.raw, 'host')?.trim();
  const wsSource = host && HOST_HEADER_RE.test(host) ? ` ${secure ? 'wss' : 'ws'}://${host}` : '';
  return [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "media-src 'self' blob:",
    "font-src 'self' data:",
    `connect-src 'self'${wsSource}`,
    "worker-src 'self' blob:",
    "frame-ancestors 'none'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join('; ');
}

function applyWebSecurityHeaders(req: FastifyRequest, reply: FastifyReply): void {
  reply.header('Content-Security-Policy', buildContentSecurityPolicy(req));
  reply.header('X-Frame-Options', 'DENY');
  reply.header('X-Content-Type-Options', 'nosniff');
  reply.header('Referrer-Policy', 'no-referrer');
  reply.header('Cross-Origin-Opener-Policy', 'same-origin');
  reply.header('Cross-Origin-Resource-Policy', 'same-origin');
  reply.header(
    'Permissions-Policy',
    'camera=(), geolocation=(), payment=(), usb=(), microphone=(self)',
  );
  if (isIncomingRequestSecure(req.raw)) {
    reply.header('Strict-Transport-Security', 'max-age=15552000');
  }
}

function resolveConfinedFile(webRoot: string, decodedPath: string): string | null {
  if (decodedPath.includes('\0') || decodedPath.includes('\\') || hasDotSegment(decodedPath)) {
    return null;
  }
  const relative = decodedPath.replace(/^\/+/, '');
  if (!relative) return null;
  const candidate = resolve(webRoot, relative);
  if (candidate !== webRoot && !candidate.startsWith(`${webRoot}${sep}`)) return null;
  if (!existsSync(candidate)) return null;
  let realPath: string;
  try {
    realPath = realpathSync(candidate);
  } catch {
    return null;
  }
  if (!realPath.startsWith(`${webRoot}${sep}`)) return null;
  try {
    if (!statSync(realPath).isFile()) return null;
  } catch {
    return null;
  }
  return realPath;
}

function sendStaticFile(
  req: FastifyRequest,
  reply: FastifyReply,
  filePath: string,
  cacheControl: string,
): FastifyReply {
  const ext = extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] ?? 'application/octet-stream';
  applyWebSecurityHeaders(req, reply);
  reply.header('Content-Type', contentType);
  reply.header('Cache-Control', cacheControl);
  const body = readFileSync(filePath);
  if (req.method === 'HEAD') {
    reply.header('Content-Length', String(body.byteLength));
    return reply.code(200).send();
  }
  return reply.code(200).send(body);
}

/**
 * Registers hardened same-origin static hosting for the `@haus/web` SPA on the Hub Fastify server.
 * Backend namespaces (`/api`, `/health`, `/cluster`, `/v1`, `/webhooks`, `/ha`, `/auth`, `/ingress`)
 * are never intercepted.
 */
export function registerHubWebHost(
  fastify: FastifyInstance,
  options: HubWebHostOptions = {},
): void {
  let cachedRoot = resolveHubWebDirectory(options.webDirectory);

  fastify.addHook('onRequest', async (req, reply) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return;
    const rawUrl = req.raw.url ?? '/';
    const rawPath = rawUrl.split('?', 1)[0] ?? '/';
    if (isReservedBackendPath(rawPath)) return;

    let decodedPath: string;
    try {
      decodedPath = decodeURIComponent(rawPath);
    } catch {
      applyWebSecurityHeaders(req, reply);
      return reply.code(400).type('text/plain; charset=utf-8').send('Bad Request');
    }

    if (isReservedBackendPath(decodedPath)) return;
    if (decodedPath.includes('\0') || decodedPath.includes('\\') || hasDotSegment(decodedPath)) {
      applyWebSecurityHeaders(req, reply);
      return reply.code(404).type('text/plain; charset=utf-8').send('Not Found');
    }

    if (!cachedRoot || !existsSync(join(cachedRoot, 'index.html'))) {
      cachedRoot = resolveHubWebDirectory(options.webDirectory);
    }

    if (!cachedRoot) {
      if (decodedPath === '/' || decodedPath === '/index.html') {
        applyWebSecurityHeaders(req, reply);
        reply.header('Cache-Control', 'no-store');
        return reply
          .code(503)
          .type('text/html; charset=utf-8')
          .send(req.method === 'HEAD' ? '' : NOT_BUILT_HTML);
      }
      return;
    }

    const filePath = resolveConfinedFile(cachedRoot, decodedPath);
    if (filePath) {
      const isIndex = filePath === join(cachedRoot, 'index.html');
      const cacheControl = isIndex
        ? 'no-store'
        : decodedPath.startsWith('/assets/')
          ? 'public, max-age=31536000, immutable'
          : 'public, max-age=3600';
      return sendStaticFile(req, reply, filePath, cacheControl);
    }

    if (isLikelyStaticAssetPath(decodedPath)) {
      applyWebSecurityHeaders(req, reply);
      reply.header('Cache-Control', 'no-store');
      return reply
        .code(404)
        .type('text/plain; charset=utf-8')
        .send(req.method === 'HEAD' ? '' : 'Not Found');
    }

    const accept = (readRequestHeader(req.raw, 'accept') ?? '').toLowerCase();
    if (accept && !accept.includes('text/html') && !accept.includes('*/*')) {
      applyWebSecurityHeaders(req, reply);
      return reply
        .code(404)
        .type('text/plain; charset=utf-8')
        .send(req.method === 'HEAD' ? '' : 'Not Found');
    }

    return sendStaticFile(req, reply, join(cachedRoot, 'index.html'), 'no-store');
  });
}
