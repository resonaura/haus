/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { randomBytes } from 'node:crypto';
import { lstatSync, unlinkSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import {
  exact,
  identifier,
  parseCanonical,
  positive,
} from '../../packages/core/src/protocol/releases.ts';
import { root } from '../../firmware/nano/tools/sdk.ts';
import {
  checkEnrollment,
  devSigner,
  enroll,
  privateDirectory,
  readSmall,
  rotateDev,
  type Enrollment,
} from '../updates/trust.ts';
import { nanoInputs, nanoInventory, publish } from '../updates/publish.ts';
import { importBundle, verifyBundle } from '../updates/bundle.ts';
import { UpdateJournal, VirtualSlots } from '../updates/journal.ts';
import { pull } from '../updates/relay.ts';
import { repository, simulatedNano } from '../updates/server.ts';
import { hubInventory, publishHub } from './payload.ts';

function publicTrust(path: string) {
  const cert = parseCanonical(readSmall(path, true));
  exact(cert, 'root grant signature');
  if (typeof cert.root !== 'string') throw new Error('invalid-trust-file');
  checkEnrollment(cert, cert.root, 'dev', 1);
  return cert;
}
function secret() {
  if (process.stdin.isTTY)
    throw new Error('Pass Dev signing passphrase on stdin from a password manager');
  const bytes = readFileSync(0);
  if (bytes.length < 16 || bytes.length > 1024) throw new Error('invalid-passphrase-length');
  return bytes;
}

export async function otaWorkflow(
  argv: string[],
  build: (commands: readonly string[], cwd: string) => void,
  base = join(root, '.local/haus-update'),
) {
  const { values: v } = parseArgs({
    args: argv.filter((x) => x !== '--'),
    options: {
      ota: { type: 'string' },
      target: { type: 'string' },
      pin: { type: 'string' },
      board: { type: 'string' },
      sequence: { type: 'string' },
      release: { type: 'string' },
      file: { type: 'string' },
      port: { type: 'string' },
      socket: { type: 'boolean' },
      config: { type: 'string' },
      'dry-run': { type: 'boolean' },
      'skip-build': { type: 'boolean' },
    },
  });
  const action = v.ota;
  const keys = join(base, 'keys'),
    repo = join(base, 'repo'),
    certFile = join(keys, 'public.json');
  if (action === 'init' || action === 'rotate') {
    if (v['dry-run']) throw new Error('Key management is separate from dry-run');
    privateDirectory(base);
    const password = secret();
    try {
      const cert = rotateDev(
        keys,
        password,
        Date.now(),
        action === 'rotate' ? publicTrust(certFile) : undefined,
      );
      console.log('Dev root (public)', cert.root, 'generation', cert.grant.generation);
    } finally {
      password.fill(0);
    }
    return;
  }
  if (!v.target) throw new Error('Select enrolled Dev targets with --target');
  const names = v.target.split(',');
  for (const name of names) {
    identifier(name);
    if (name.length > 64) throw new Error('target-name-too-long');
  }
  if (new Set(names).size !== names.length) throw new Error('duplicate-target');
  const dirs = names.map((name) => join(base, 'targets', name));
  const board = v.board;
  if (!board && names.length > 1 && action !== 'publish' && action !== 'enroll')
    throw new Error('Select one Hub payload');
  const spec = board ? nanoInventory(board) : hubInventory(names[0]);
  const pinFile = (dir: string) => join(dir, 'enrolled.json');
  const tokenFile = (dir: string) => join(dir, 'token');
  const repoToken = (dir: string) => join(dir, 'repository-token');
  if (action === 'enroll') {
    if (!v.pin || v['dry-run']) throw new Error('Enrollment requires an explicit root pin');
    const cert = publicTrust(certFile);
    for (const dir of dirs) {
      privateDirectory(dir);
      enroll(pinFile(dir), cert, v.pin, 'dev', Date.now());
      for (const file of [tokenFile(dir), repoToken(dir)])
        if (!existsSync(file))
          writeFileSync(file, randomBytes(32).toString('hex'), {
            mode: 0o600,
            flag: 'wx',
            flush: true,
          });
      console.log('Local Dev enrollment', dir);
    }
    return;
  }
  const trust = (dir: string): Enrollment => {
    const cert = publicTrust(pinFile(dir));
    checkEnrollment(cert, cert.root, 'dev', Date.now());
    return cert;
  };
  for (const dir of dirs) trust(dir);
  if (action === 'publish') {
    const sequence = Number(v.sequence);
    positive(sequence);
    const cert = publicTrust(certFile);
    if (dirs.some((dir) => trust(dir).signature !== cert.signature))
      throw new Error('re-enrollment-required');
    if (board && v['dry-run']) {
      console.log('Local Dev publication only', names, spec.target, sequence);
      return;
    }
    const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
    if (!board) {
      await publishHub({
        names,
        config: v.config,
        sequence,
        version,
        repo,
        build,
        skipBuild: v['skip-build'] ?? false,
        dryRun: v['dry-run'] ?? false,
        sign: () => unlock(keys),
      });
      return;
    }
    const { parts } = nanoInputs(board);
    const sdk = JSON.parse(readFileSync(join(root, 'firmware/nano/sdk-lock.json'), 'utf8'));
    const path = await publish(
      repo,
      unlock(keys),
      spec,
      parts,
      sequence,
      version,
      Date.now(),
      'Nano Dev · ' + board,
      sdk,
    );
    for (const dir of dirs) await verifyBundle(path, trust(dir), spec, Date.now());
    console.log('Signed local Dev bundle', path);
    return;
  }
  if (action === 'import' && v.file) {
    const path = resolve(v.file);
    for (const dir of dirs) await verifyBundle(path, trust(dir), spec, Date.now());
    if (!v['dry-run'])
      console.log('Imported', await importBundle(path, repo, trust(dirs[0]), spec, Date.now()));
    return;
  }
  if (action === 'pull') {
    if (dirs.length !== 1 || !v.port || v['dry-run'])
      throw new Error('Pull requires one selected target and a local repository port');
    const dir = dirs[0];
    const dest = await pull({
      port: Number(v.port),
      token: readSmall(repoToken(dir), true),
      current: spec,
      trust: () => trust(dir),
      cache: join(base, 'cache'),
      destination: join(dir, 'downloads'),
      quota: 1024 ** 3,
    });
    console.log('Verified offline bundle', dest);
    return;
  }
  identifier(v.release);
  const bundle = join(repo, v.release + '.hnb');
  for (const dir of dirs) {
    const { manifest, order, requiredBytes } = await verifyBundle(
      bundle,
      trust(dir),
      spec,
      Date.now(),
    );
    console.log('Verified Dev package', manifest.buildId, order, requiredBytes);
  }
  if (v['dry-run'] || action === 'verify') return;
  if (dirs.length !== 1) throw new Error('One loopback listener per target');
  const dir = dirs[0],
    token = readSmall(action === 'serve' ? repoToken(dir) : tokenFile(dir), true);
  const port = Number(v.port ?? 0);
  positive(port, 0);
  if (port > 65535) throw new Error('invalid-port');
  let server;
  if (action === 'serve') server = repository(bundle, token, trust(dir));
  else if (action === 'simulate' && board) {
    const { reserveUpdateWriter } = await import('../../apps/hub/src/storage/updates/writer.ts');
    const release = await reserveUpdateWriter(join(dir, 'writer.sqlite'));
    try {
      const journal = new UpdateJournal(
        join(dir, 'device'),
        spec,
        () => trust(dir),
        new VirtualSlots(join(dir, 'slots')),
        Date.now,
      );
      server = await simulatedNano(names[0], bundle, token, journal, {
        paused: false,
        automatic: false,
        rolloutPercent: 100,
        startUtcMinute: 0,
        endUtcMinute: 0,
      });
      server.once('close', () => {
        void release().catch(() => {
          console.error('Cannot close simulation writer');
          process.exitCode = 1;
        });
      });
    } catch (error) {
      await release();
      throw error;
    }
  } else
    throw new Error(
      'Use --ota init, rotate, enroll, publish, verify, serve, pull, import or simulate with --board',
    );
  if (v.socket) {
    if (action !== 'simulate' || v.port)
      throw new Error('Choose --socket or --port for simulation');
    const path = join(dir, 'api.sock');
    if (Buffer.byteLength(path) > 100) throw new Error('Socket path too long');
    privateDirectory(dir);
    // Only the exclusive writer may remove a stale socket after a crash.
    const info = lstatSync(path, { throwIfNoEntry: false });
    if (info?.isSocket() && info.uid === process.getuid?.()) unlinkSync(path);
    server.listen(path, () => console.log('Dev Nano socket', path));
    return;
  }
  server.listen(port, '127.0.0.1', () => {
    const address = server.address();
    if (address && typeof address === 'object')
      console.log(
        action,
        'http://127.0.0.1:' + address.port,
        'Dev only. Token file',
        action === 'serve' ? repoToken(dir) : tokenFile(dir),
      );
  });
}

function unlock(keys: string) {
  const password = secret();
  try {
    return devSigner(keys, password, Date.now());
  } finally {
    password.fill(0);
  }
}
