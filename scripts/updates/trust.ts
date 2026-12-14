/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  randomBytes,
  scryptSync,
  sign,
  verify,
  type KeyObject,
} from 'node:crypto';
import {
  constants,
  closeSync,
  openSync,
  readSync,
  fstatSync,
  writeFileSync,
  mkdirSync,
  renameSync,
  fsyncSync,
  lstatSync,
} from 'node:fs';
import { join } from 'node:path';
import {
  canonical,
  exact,
  parseCanonical,
  positive,
  signature,
  validateRelease,
  type ReleaseManifest,
  type ReleasePart,
  type TrustDomain,
} from '../../packages/core/src/protocol/releases.ts';

export const digest = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');
const publicId = (key: KeyObject) =>
  key.export({ type: 'spki', format: 'der' }).toString('base64url');
const signed = (role: string, body: unknown) =>
  Buffer.from('haus.release.v1/' + role + '\0' + canonical(body), 'utf8');

function verifyRole(key: string, role: string, body: unknown, sig: unknown) {
  signature(sig);
  const pub = createPublicKey({ format: 'der', type: 'spki', key: Buffer.from(key, 'base64url') });
  if (
    pub.asymmetricKeyType !== 'ed25519' ||
    publicId(pub) !== key ||
    !verify(null, signed(role, body), pub, Buffer.from(sig, 'base64url'))
  )
    throw new Error('invalid-' + role + '-signature');
}
export function privateDirectory(path: string) {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  const info = lstatSync(path);
  if (!info.isDirectory() || info.uid !== process.getuid?.() || info.mode & 0o077)
    throw new Error('unsafe-directory');
}
export function persist(file: string, value: unknown) {
  const temp = file + '.' + randomBytes(10).toString('hex');
  writeFileSync(temp, canonical(value), { mode: 0o600, flag: 'wx', flush: true });
  renameSync(temp, file);
  const dir = openSync(join(file, '..'), 'r');
  try {
    fsyncSync(dir);
  } finally {
    closeSync(dir);
  }
}
export function readSmall(file: string, secret = false) {
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (
      !stat.isFile() ||
      stat.size > 65536 ||
      stat.nlink !== 1 ||
      (secret && (stat.mode & 0o077 || stat.uid !== process.getuid?.()))
    )
      throw new Error('unsafe-metadata');
    const bytes = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < bytes.length) {
      const count = readSync(fd, bytes, offset, bytes.length - offset, offset);
      if (!count) throw new Error('metadata-size');
      offset += count;
    }
    if (fstatSync(fd).size !== stat.size) throw new Error('metadata-size');
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } finally {
    closeSync(fd);
  }
}

interface Delegation {
  domain: TrustDomain;
  generation: number;
  expires: number;
  metadata: string;
  artifact: string;
}
export interface Enrollment {
  root: string;
  grant: Delegation;
  signature: string;
}
export function checkEnrollment(
  value: unknown,
  root: string,
  domain: TrustDomain,
  now: number,
): asserts value is Enrollment {
  exact(value, 'root grant signature');
  const grant = value.grant;
  exact(grant, 'domain generation expires metadata artifact');
  if (
    value.root !== root ||
    grant.domain !== domain ||
    typeof grant.metadata !== 'string' ||
    typeof grant.artifact !== 'string' ||
    new Set([root, grant.metadata, grant.artifact]).size !== 3
  )
    throw new Error('untrusted-root');
  positive(grant.generation);
  positive(grant.expires);
  positive(now);
  verifyRole(root, 'delegation', grant, value.signature);
  if (grant.expires <= now) throw new Error('expired-delegation');
}
export function enroll(
  file: string,
  candidate: unknown,
  root: string,
  domain: TrustDomain,
  now: number,
) {
  checkEnrollment(candidate, root, domain, now);
  let previous: unknown;
  try {
    previous = parseCanonical(readSmall(file, true));
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
    persist(file, candidate);
    return;
  }
  // Even expired local delegations retain their generation floor.
  checkEnrollment(previous, root, domain, 1);
  if (candidate.grant.generation <= previous.grant.generation) throw new Error('stale-enrollment');
  persist(file, candidate);
}

function derive(password: Buffer, salt: Buffer) {
  if (password.length < 16 || password.length > 1024) throw new Error('passphrase-length');
  return scryptSync(password, salt, 32, { N: 65536, r: 8, p: 1, maxmem: 128 * 1024 ** 2 });
}
function storeKey(path: string, secret: Buffer, key: KeyObject) {
  const salt = randomBytes(32),
    passphrase = derive(secret, salt);
  try {
    const pem = key.export({ type: 'pkcs8', format: 'pem', cipher: 'aes-256-cbc', passphrase });
    writeFileSync(path, Buffer.concat([salt, Buffer.from(pem)]).toString('base64'), {
      mode: 0o600,
      flag: 'wx',
      flush: true,
    });
  } finally {
    passphrase.fill(0);
  }
}
function loadKey(path: string, secret: Buffer) {
  const bytes = Buffer.from(readSmall(path, true), 'base64');
  const passphrase = derive(secret, bytes.subarray(0, 32));
  try {
    return createPrivateKey({ key: bytes.subarray(32), format: 'pem', passphrase });
  } finally {
    passphrase.fill(0);
  }
}

// Only the explicit init / rotation path opens the root key.
export function rotateDev(
  dir: string,
  secret: Buffer,
  now: number,
  previous?: Enrollment,
): Enrollment {
  privateDirectory(dir);
  const path = join(dir, 'root.key');
  const root = previous ? loadKey(path, secret) : generateKeyPairSync('ed25519').privateKey;
  const id = publicId(createPublicKey(root));
  if (previous) checkEnrollment(previous, id, 'dev', 1);
  else storeKey(path, secret, root);
  const generation = (previous?.grant.generation ?? 0) + 1;
  const grant: Delegation = {
    domain: 'dev',
    generation,
    expires: now + 90 * 86400000,
    metadata: '',
    artifact: '',
  };
  for (const role of ['metadata', 'artifact'] as const) {
    const pair = generateKeyPairSync('ed25519');
    grant[role] = publicId(pair.publicKey);
    storeKey(join(dir, role + '-' + generation + '.key'), secret, pair.privateKey);
  }
  const cert = {
    root: id,
    grant,
    signature: sign(null, signed('delegation', grant), root).toString('base64url'),
  };
  persist(join(dir, 'public.json'), cert);
  return cert;
}
export function devSigner(dir: string, secret: Buffer, now: number) {
  const cert = parseCanonical(readSmall(join(dir, 'public.json'), true));
  exact(cert, 'root grant signature');
  if (typeof cert.root !== 'string') throw new Error('invalid-root');
  checkEnrollment(cert, cert.root, 'dev', now);
  const { generation } = cert.grant;
  const meta = loadKey(join(dir, 'metadata-' + generation + '.key'), secret);
  const artifact = loadKey(join(dir, 'artifact-' + generation + '.key'), secret);
  if (
    publicId(createPublicKey(meta)) !== cert.grant.metadata ||
    publicId(createPublicKey(artifact)) !== cert.grant.artifact
  )
    throw new Error('key-substitution');
  return {
    cert,
    signRelease(m: Omit<ReleaseManifest, 'artifacts'>, parts: ReleasePart[]) {
      if (m.domain !== 'dev' || m.keyGeneration !== generation)
        throw new Error('wrong-signing-role');
      const artifacts = parts.map((part) => ({
        ...part,
        signature: sign(null, signed('artifact', { ...m, part }), artifact).toString('base64url'),
      }));
      const manifest = { ...m, artifacts };
      validateRelease(manifest);
      const envelope = canonical({
        algorithm: 'Ed25519',
        manifest,
        signature: sign(null, signed('metadata', manifest), meta).toString('base64url'),
      });
      verifyMetadata(envelope, cert, 'dev', Date.now());
      return envelope;
    },
  };
}

export function verifyMetadata(
  raw: string,
  enrollment: Enrollment,
  domain: TrustDomain,
  now: number,
) {
  // Enrollment comes from local protected state, never from the bundle or server.
  checkEnrollment(enrollment, enrollment.root, domain, now);
  const doc = parseCanonical(raw);
  exact(doc, 'algorithm manifest signature');
  if (doc.algorithm !== 'Ed25519') throw new Error('unknown-algorithm');
  const grant = enrollment.grant;
  verifyRole(grant.metadata, 'metadata', doc.manifest, doc.signature);
  const m = doc.manifest;
  validateRelease(m);
  if (
    m.domain !== domain ||
    m.keyGeneration !== grant.generation ||
    (domain === 'production' && m.dirty)
  )
    throw new Error('untrusted-domain');
  if (
    m.timestamp > now ||
    now >= m.expires ||
    m.expires > grant.expires ||
    m.expires - m.timestamp > 30 * 86400000
  )
    throw new Error('expired-or-future-release');
  const { artifacts, ...context } = m;
  for (const { signature: sig, ...part } of artifacts)
    verifyRole(grant.artifact, 'artifact', { ...context, part }, sig);
  return m;
}
