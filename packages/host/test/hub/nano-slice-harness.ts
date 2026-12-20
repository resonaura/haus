/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/**
 * Isolated TLS/HTTPS + mock Shelly Gen2/WLED harness for the Nano cross-language vertical slice.
 */

import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import type { TLSSocket } from 'node:tls';
import { fileURLToPath } from 'node:url';
import type { KeyValuePersistence } from '@haus/core/sync';

export interface BootInfo {
  readonly staPort: number;
  readonly apPort: number;
  readonly hubId: string;
  readonly homeId: string;
  readonly setupPop: string;
  readonly tlsFingerprint: string;
  readonly provisioned: boolean;
  readonly certPem: string;
  readonly mdnsTxt: Record<string, string>;
}

export interface TlsResponse {
  readonly status: number;
  readonly etag?: string;
  readonly peerFingerprint256: string;
  readonly body: unknown;
}

export function ensureNanoTlsServerBinary(compact = false): string {
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
  const script = join(repoRoot, 'packages/native/tools/build-tls-server.ts');
  const res = spawnSync(process.execPath, compact ? [script, '--compact'] : [script], {
    cwd: repoRoot,
    encoding: 'utf8',
  });
  if (res.status !== 0) {
    throw new Error(`Failed building nano-tls-server:\n${res.stderr || res.stdout}`);
  }
  return res.stdout.trim();
}

export class NanoProcess {
  private readonly lineWaiters: Array<(line: string) => void> = [];
  private readonly lineQueue: string[] = [];
  private buffer = '';

  constructor(private readonly child: ChildProcessWithoutNullStreams) {
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      this.buffer += chunk;
      let nl = this.buffer.indexOf('\n');
      while (nl !== -1) {
        const line = this.buffer.slice(0, nl).trim();
        this.buffer = this.buffer.slice(nl + 1);
        if (line) {
          const waiter = this.lineWaiters.shift();
          if (waiter) waiter(line);
          else this.lineQueue.push(line);
        }
        nl = this.buffer.indexOf('\n');
      }
    });
  }

  static async spawn(
    bin: string,
    flashPath: string,
  ): Promise<{ proc: NanoProcess; boot: BootInfo }> {
    const child = spawn(bin, ['--flash', flashPath], { stdio: ['pipe', 'pipe', 'pipe'] });
    const stderrChunks: string[] = [];
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (d: string) => stderrChunks.push(d));
    const proc = new NanoProcess(child);
    const first = await proc.nextLine(10_000).catch((err) => {
      throw new Error(`Nano process failed to boot: ${String(err)}\n${stderrChunks.join('')}`);
    });
    return { proc, boot: JSON.parse(first) as BootInfo };
  }

  nextLine(timeoutMs = 5_000): Promise<string> {
    const queued = this.lineQueue.shift();
    if (queued !== undefined) return Promise.resolve(queued);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error('Timed out waiting for Nano stdout')),
        timeoutMs,
      );
      this.lineWaiters.push((line) => {
        clearTimeout(timer);
        resolve(line);
      });
    });
  }

  async command(cmd: string): Promise<Record<string, unknown>> {
    this.child.stdin.write(`${cmd}\n`);
    return JSON.parse(await this.nextLine()) as Record<string, unknown>;
  }

  async stop(): Promise<void> {
    if (this.child.exitCode !== null) return;
    this.child.stdin.write('shutdown\n');
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        this.child.kill('SIGKILL');
        resolve();
      }, 2_000);
      this.child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }
}

export function pinnedHttps(
  port: number,
  certPem: string | undefined,
  opts: {
    method?: string;
    path: string;
    bearer?: string;
    headers?: Record<string, string>;
    body?: unknown;
  },
): Promise<TlsResponse> {
  return new Promise((resolve, reject) => {
    const payload = opts.body !== undefined ? JSON.stringify(opts.body) : undefined;
    const headers: Record<string, string> = {
      accept: 'application/json',
      ...(opts.bearer ? { authorization: `Bearer ${opts.bearer}` } : {}),
      ...(payload
        ? {
            'content-type': 'application/json',
            'content-length': String(Buffer.byteLength(payload)),
          }
        : {}),
      ...opts.headers,
    };
    const req = httpsRequest(
      {
        host: '127.0.0.1',
        port,
        method: opts.method ?? 'GET',
        path: opts.path,
        headers,
        ...(certPem ? { ca: certPem } : {}),
        rejectUnauthorized: true,
      },
      (res) => {
        const chunks: Buffer[] = [];
        const tlsSock = res.socket as TLSSocket;
        const peerFp = (tlsSock.getPeerCertificate().fingerprint256 ?? '')
          .replaceAll(':', '')
          .toLowerCase();
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let body: unknown = undefined;
          if (text) {
            try {
              body = JSON.parse(text);
            } catch {
              body = text;
            }
          }
          const rawEtag = res.headers.etag;
          resolve({
            status: res.statusCode ?? 0,
            etag: typeof rawEtag === 'string' ? rawEtag : undefined,
            peerFingerprint256: peerFp,
            body,
          });
        });
      },
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

export function openFileKv(filePath: string): KeyValuePersistence {
  const loadMap = async (): Promise<Record<string, string>> => {
    try {
      return JSON.parse(await readFile(filePath, 'utf8')) as Record<string, string>;
    } catch {
      return {};
    }
  };
  let tail = Promise.resolve();
  const update = (mutate: (map: Record<string, string>) => void) => {
    const result = tail.then(async () => {
      const map = await loadMap();
      mutate(map);
      const temp = filePath + '.next';
      await writeFile(temp, JSON.stringify(map), { mode: 0o600 });
      await rename(temp, filePath);
    });
    tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  };
  return {
    async getItem(key) {
      await tail;
      return (await loadMap())[key] ?? null;
    },
    setItem(key, value) {
      return update((map) => {
        map[key] = value;
      });
    },
    removeItem(key) {
      return update((map) => {
        delete map[key];
      });
    },
  };
}

export function makePinnedApiGet(port: number, certPem: string, bearer: string) {
  return async (path: string): Promise<unknown> => {
    const r = await pinnedHttps(port, certPem, { path, bearer });
    if (r.status < 200 || r.status >= 300) {
      throw Object.assign(new Error(`HTTP ${r.status}`), { status: r.status });
    }
    return r.body;
  };
}

export function startMockLanDevices() {
  const state = { shellyOn: false, wledOn: false, wledBri: 128, shellyCmds: 0, wledCmds: 0 };
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      let reply: Record<string, unknown> = {};
      if (req.method === 'POST' && req.url?.startsWith('/rpc/Switch.Set')) {
        const prev = state.shellyOn;
        const body = JSON.parse(raw || '{}') as { on?: boolean };
        state.shellyOn = Boolean(body.on);
        state.shellyCmds += 1;
        reply = { was_on: prev };
      } else if (req.method === 'GET' && req.url?.startsWith('/rpc/Switch.GetStatus')) {
        reply = { id: 0, output: state.shellyOn };
      } else if (req.method === 'POST' && req.url === '/json/state') {
        const body = JSON.parse(raw || '{}') as { on?: boolean; bri?: number };
        if (typeof body.on === 'boolean') state.wledOn = body.on;
        if (typeof body.bri === 'number') state.wledBri = body.bri;
        state.wledCmds += 1;
        reply = { on: state.wledOn, bri: state.wledBri };
      } else if (req.method === 'GET' && req.url === '/json/state') {
        reply = { on: state.wledOn, bri: state.wledBri };
      }
      const json = JSON.stringify(reply);
      res.writeHead(200, {
        'content-type': 'application/json',
        'content-length': Buffer.byteLength(json),
      });
      res.end(json);
    });
  });
  return new Promise<{ port: number; state: typeof state; close: () => Promise<void> }>(
    (resolve) => {
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        const port = typeof addr === 'object' && addr ? addr.port : 0;
        resolve({
          port,
          state,
          close: () => new Promise<void>((done) => server.close(() => done())),
        });
      });
    },
  );
}

export async function versionedPath(boot: BootInfo, path: string, bearer: string) {
  const heads = await pinnedHttps(boot.staPort, boot.certPem, { path: '/api/sync/heads', bearer });
  if (heads.status !== 200) throw new Error('Cannot read revision');
  return path + '?ifConfig=' + (heads.body as { configRevision: string }).configRevision;
}
