/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import {
  canonical,
  eligible,
  exact,
  parseCanonical,
  type ReleaseManifest,
  type UpdatePolicy,
} from '../../packages/core/src/protocol/releases.ts';
import type {
  UnifiedUpdatesSummary,
  UnifiedUpdateRecord,
} from '../../packages/core/src/transport/integrations.ts';
import { digest, readSmall, verifyMetadata, type Enrollment } from './trust.ts';
import { UpdateJournal, terminal, type Operation } from './journal.ts';

type Handler = (req: IncomingMessage, res: ServerResponse) => Promise<void>;
function localApi(secret: string, handler: Handler) {
  if (!/^[a-f0-9]{64}$/.test(secret)) throw new Error('invalid-token');
  const expected = Buffer.from('Bearer ' + secret);
  let window = Date.now(),
    requests = 0;
  const server = createServer(
    { requestTimeout: 10000, headersTimeout: 5000, maxHeaderSize: 4096 },
    (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      if (Date.now() - window > 60000) {
        window = Date.now();
        requests = 0;
      }
      if (++requests > 240) {
        res.writeHead(429).end();
        return;
      }
      const actual = Buffer.from(req.headers.authorization ?? '');
      if (
        req.headers.origin ||
        expected.length !== actual.length ||
        !timingSafeEqual(expected, actual)
      ) {
        res.writeHead(401).end();
        return;
      }
      void handler(req, res).catch(() => {
        if (res.headersSent) res.destroy();
        else res.writeHead(409).end('Request rejected');
      });
    },
  );
  server.maxConnections = 12;
  return server;
}
export function repository(dir: string, token: string, trust: Enrollment) {
  return localApi(token, async (req, res) => {
    const m = verifyMetadata(readSmall(join(dir, 'manifest.json')), trust, 'dev', Date.now());
    const name = req.url?.slice(1);
    if (
      req.method !== 'GET' ||
      !name ||
      !['manifest.json', 'sbom.json', ...m.artifacts.map((a) => a.sha256)].includes(name)
    ) {
      res.writeHead(404).end();
      return;
    }
    const file = await open(
      join(dir, name),
      constants.O_NOFOLLOW | constants.O_RDONLY | constants.O_NONBLOCK,
    );
    try {
      const info = await file.stat();
      const expected = m.artifacts.find((p) => p.sha256 === name)?.size;
      if (
        !info.isFile() ||
        info.nlink !== 1 ||
        (expected ? info.size !== expected : info.size > 1024 ** 2)
      )
        throw new Error('unsafe-file');
      const range = req.headers.range;
      const offset = range ? Number(/^bytes=(\d+)-$/.exec(range)?.[1]) : 0;
      if (!Number.isSafeInteger(offset) || offset >= info.size) {
        res.writeHead(416).end();
        return;
      }
      if (range)
        res.setHeader('Content-Range', 'bytes ' + offset + '-' + (info.size - 1) + '/' + info.size);
      res.writeHead(range ? 206 : 200, {
        'Content-Type': 'application/octet-stream',
        'Accept-Ranges': 'bytes',
        'Content-Length': info.size - offset,
      });
      await pipeline(
        file.createReadStream({ autoClose: false, start: offset, end: info.size - 1 }),
        res,
      );
    } finally {
      await file.close();
    }
  });
}

function send(res: ServerResponse, body: unknown, status = 200) {
  res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
}
async function input(req: IncomingMessage) {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 1024) throw new Error('request-too-large');
    chunks.push(chunk);
  }
  return parseCanonical(Buffer.concat(chunks).toString('utf8'));
}
export function phaseStatus(op: Operation) {
  return !terminal(op.phase)
    ? 'running'
    : op.phase === 'committed'
      ? 'completed'
      : op.phase === 'cancelled'
        ? 'interrupted'
        : 'failed';
}
export async function simulatedNano(
  name: string,
  dir: string,
  token: string,
  journal: UpdateJournal,
  policy: UpdatePolicy,
) {
  const { DeviceRegistry } = await import('../../packages/core/dist/device/registry.js');
  const registry = new DeviceRegistry();
  const id = 'nano:' + name;
  const initial = journal.snapshot();
  registry.registerDevice({
    id,
    name: 'Simulated Nano · ' + name,
    source: { instanceId: 'nano-dev', externalId: id },
    category: 'compute',
    connectivity: { protocol: 'virtual' },
    availability: 'online',
    endpoints: [],
    model: initial.inventory.target.board,
    firmwareVersion: initial.version,
    metadata: { simulated: true },
  });
  const bucket = parseInt(digest(name).slice(0, 8), 16) % 100;
  const allowed = () => eligible(policy, true, bucket, journal.clock());
  const trusted = () =>
    verifyMetadata(readSmall(join(dir, 'manifest.json')), journal.trust(), 'dev', journal.clock());
  const identity = (m: ReleaseManifest) => id + ':' + m.releaseId;
  async function list(): Promise<UnifiedUpdatesSummary> {
    const m = trusted(),
      state = journal.snapshot();
    const op = state.operation;
    const progress = op && !terminal(op.phase);
    const installed = state.active === m.releaseId;
    const checkedAt = new Date(journal.clock()).toISOString();
    const available = !installed && m.sequence > state.inventory.sequence;
    let ready = false;
    if ((available || installed) && !progress && op?.phase !== 'recovery') {
      try {
        if (installed) ready = await journal.verifyActive(m);
        else {
          const candidate = await journal.inspect(dir);
          ready = canonical(candidate.manifest) === canonical(m);
        }
      } catch {
        ready = false;
      }
    }
    const unhealthy = installed && !ready && !progress && op?.phase !== 'recovery';
    const canInstall = available && ready && allowed();
    const item: UnifiedUpdateRecord = {
      id: identity(m),
      category: 'firmware',
      domain: 'haus-nano',
      title: 'Simulated Nano · ' + name,
      updateAvailable: available,
      canInstall,
      installedVersion: state.version,
      latestVersion: m.version,
      releaseSummary: m.changelog,
      compatibility: ready ? 'verified' : progress || installed ? 'unknown' : 'incompatible',
      ...(op
        ? {
            operationId: op.operationId,
            updatePhase: op.phase,
            updateStatus: phaseStatus(op),
            updateRevision: op.revision,
            updateErrorCode: op.error,
          }
        : {}),
      ...(unhealthy
        ? {
            updateStatus: 'failed' as const,
            updatePhase: 'health',
            updateErrorCode: 'active-integrity',
          }
        : {}),
      release: {
        domain: m.domain,
        channel: m.channel,
        buildId: m.buildId,
        commit: m.commit,
        simulated: true,
        sequence: m.sequence,
        keyGeneration: m.keyGeneration,
        bytes: m.artifacts.reduce((n, a) => n + a.size, 0),
        verified: ready,
        board: m.target.board,
        parts: m.artifacts.map(({ hardware, abi, sha256 }) => ({ hardware, abi, sha256 })),
      },
    };
    return { checkedAt, total: 1, availableCount: available ? 1 : 0, items: [item] };
  }
  let timer: NodeJS.Timeout | undefined;
  let stopped = false;
  function progress() {
    if (stopped) return;
    const op = journal.snapshot().operation;
    if (!op || terminal(op.phase)) return;
    timer = setTimeout(() => {
      void journal
        .step()
        .then((next) => {
          if (next.phase === 'committed')
            registry.updateDevice(id, { firmwareVersion: journal.snapshot().version });
          progress();
        })
        .catch(() => console.error('Simulation halted at durable revision', op.revision));
    }, 100);
  }
  const api = localApi(token, async (req, res) => {
    if (req.method === 'GET' && req.url === '/api/devices')
      return send(res, registry.listDevices());
    if (req.method === 'GET' && req.url === '/api/updates') return send(res, await list());
    if (req.method === 'POST' && req.url === '/api/updates/check') return send(res, await list());
    if (req.method === 'POST' && req.url === '/api/updates/install') {
      const body = await input(req);
      exact(body, 'id');
      const m = trusted();
      if (body.id !== identity(m) || !allowed()) throw new Error('ineligible');
      const op = await journal.begin(dir, m);
      progress();
      return send(res, op, 202);
    }
    if (req.method === 'GET' && req.url?.startsWith('/api/updates/operations')) {
      const state = journal.snapshot();
      const operations = [state.operation, ...state.history].filter((op): op is Operation =>
        Boolean(op),
      );
      if (req.url === '/api/updates/operations') return send(res, { operations });
      const op = operations.find(
        (item) => req.url === '/api/updates/operations/' + item.operationId,
      );
      if (op) return send(res, op);
    }
    res.writeHead(404).end();
  });
  api.once('listening', progress);
  api.once('close', () => {
    stopped = true;
    clearTimeout(timer);
  });
  return api;
}
