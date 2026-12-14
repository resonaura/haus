/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

// A single signed release covers all parts. Ed25519 is fixed by the schema.
export const products = [
  'hub',
  'docker',
  'nano',
  'mini',
  'kitsune',
  'catalog',
  'integration',
  'desktop',
  'mobile',
] as const;
export type ReleaseProduct = (typeof products)[number];
export type TrustDomain = 'dev' | 'production';

export interface ReleasePart {
  role: string;
  hardware: string;
  abi: number;
  requires: { role: string; min: number; max: number }[];
  securityVersion: number;
  size: number;
  sha256: string;
}
export interface ReleaseManifest {
  schema: 'haus.release.v1';
  product: ReleaseProduct;
  domain: TrustDomain;
  channel: string;
  releaseId: string;
  sequence: number;
  version: string;
  buildId: string;
  commit: string;
  dirty: boolean;
  timestamp: number;
  expires: number;
  keyGeneration: number;
  target: { board: string; os: string; arch: string; runtime: string; protocol: number };
  minimumSequence: number;
  epoch: number;
  data: { min: number; max: number; next: number; reversible: boolean };
  dependencies: { id: string; version: string }[];
  requiredBytes: number;
  changelog: string;
  sbomSha256: string;
  oci: null | { digest: string; provenanceSha256: string };
  artifacts: (ReleasePart & { signature: string })[];
}

export interface ReleaseInventory {
  product: ReleaseProduct;
  domain: TrustDomain;
  channel: string;
  target: ReleaseManifest['target'];
  sequence: number;
  version: string;
  epoch: number;
  schema: number;
  parts: ReleasePart[];
  dependencies: ReleaseManifest['dependencies'];
  availableBytes: number;
  backupBytes: number;
  recoveryBytes: number;
}

export function canonical(value: unknown, depth = 0): string {
  if (depth >= 12) throw new Error('metadata-depth');
  if (
    value === null ||
    typeof value === 'boolean' ||
    (typeof value === 'number' && Number.isSafeInteger(value))
  )
    return JSON.stringify(value);
  if (typeof value === 'string' && !/[\uD800-\uDFFF]/u.test(value)) return JSON.stringify(value);
  if (Array.isArray(value))
    return '[' + value.map((item) => canonical(item, depth + 1)).join(',') + ']';
  if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    const record = value as Record<string, unknown>;
    return (
      '{' +
      Object.keys(record)
        .sort()
        .map((key) => canonical(key) + ':' + canonical(record[key], depth + 1))
        .join(',') +
      '}'
    );
  }
  throw new Error('metadata-type');
}
export function parseCanonical(bytes: string): unknown {
  if (bytes.length > 65536) throw new Error('metadata-size');
  const value: unknown = JSON.parse(bytes);
  if (canonical(value) !== bytes) throw new Error('noncanonical-metadata');
  return value;
}

export function exact(value: unknown, fields: string): asserts value is Record<string, unknown> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).sort().join(' ') !== fields.split(' ').sort().join(' ') ||
    Object.keys(value).some((k) => k.includes(' '))
  )
    throw new Error('metadata-fields');
}
export function positive(value: unknown, min = 1): asserts value is number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min)
    throw new Error('metadata-number');
}
export function identifier(value: unknown): asserts value is string {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._+-]{0,95}$/.test(value))
    throw new Error('metadata-id');
}
function hex(value: unknown, size = 64) {
  if (typeof value !== 'string' || value.length !== size || !/^[a-f0-9]+$/.test(value))
    throw new Error('metadata-hash');
}
export function signature(value: unknown): asserts value is string {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]{85}[AQgw]$/.test(value))
    throw new Error('metadata-signature');
}
function list(value: unknown, n: number): asserts value is unknown[] {
  if (!Array.isArray(value) || value.length > n) throw new Error('metadata-list');
}
function unique(ids: Set<string>, id: unknown) {
  identifier(id);
  if (ids.has(id)) throw new Error('metadata-duplicate');
  ids.add(id);
}

export function validateRelease(m: unknown): asserts m is ReleaseManifest {
  exact(
    m,
    'schema product domain channel releaseId sequence version buildId commit dirty timestamp expires keyGeneration target minimumSequence epoch data dependencies requiredBytes changelog sbomSha256 oci artifacts',
  );
  if (
    m.schema !== 'haus.release.v1' ||
    !products.some((p) => p === m.product) ||
    !['dev', 'production'].some((d) => d === m.domain) ||
    typeof m.dirty !== 'boolean' ||
    typeof m.changelog !== 'string' ||
    m.changelog.length > 4096
  )
    throw new Error('metadata-release');
  for (const field of [m.channel, m.releaseId, m.version, m.buildId]) identifier(field);
  hex(m.commit, 40);
  hex(m.sbomSha256);
  for (const n of [m.sequence, m.timestamp, m.expires, m.keyGeneration]) positive(n);
  positive(m.requiredBytes);
  positive(m.minimumSequence, 0);
  positive(m.epoch, 0);
  exact(m.target, 'board os arch runtime protocol');
  for (const id of [m.target.board, m.target.os, m.target.arch, m.target.runtime]) identifier(id);
  positive(m.target.protocol);
  exact(m.data, 'min max next reversible');
  for (const n of [m.data.min, m.data.max, m.data.next]) positive(n);
  if (typeof m.data.reversible !== 'boolean') throw new Error('metadata-schema');
  if (m.product === 'docker') {
    exact(m.oci, 'digest provenanceSha256');
    hex(m.oci.provenanceSha256);
    if (typeof m.oci.digest !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(m.oci.digest))
      throw new Error('metadata-oci');
  } else if (m.oci !== null) throw new Error('metadata-oci');
  list(m.dependencies, 64);
  const ids = new Set<string>();
  for (const dep of m.dependencies) {
    exact(dep, 'id version');
    unique(ids, dep.id);
    identifier(dep.version);
  }
  list(m.artifacts, 8);
  if (!m.artifacts.length) throw new Error('no-artifacts');
  const roles = new Set<string>();
  let total = 0;
  for (const a of m.artifacts) {
    exact(a, 'role hardware abi requires securityVersion size sha256 signature');
    unique(roles, a.role);
    identifier(a.hardware);
    hex(a.sha256);
    signature(a.signature);
    positive(a.abi);
    positive(a.securityVersion, 0);
    positive(a.size);
    total += a.size;
    const peers = new Set<string>();
    list(a.requires, 7);
    for (const peer of a.requires) {
      exact(peer, 'role min max');
      unique(peers, peer.role);
      positive(peer.min);
      positive(peer.max, peer.min);
    }
  }
  if (total > m.requiredBytes || total > 16 * 1024 ** 3) throw new Error('metadata-storage');
}

function compatible(parts: ReleasePart[]): boolean {
  return parts.every((part) =>
    part.requires.every(({ role, min, max }) => {
      const peer = parts.find((p) => p.role === role);
      return peer !== undefined && peer.abi >= min && peer.abi <= max;
    }),
  );
}

// Search all reachable sets of activated parts, never permuting a part twice.
// Every edge can be traversed in reverse as long as security floors are unchanged.
export function planRelease(m: ReleaseManifest, current: ReleaseInventory) {
  validateRelease(m);
  if (
    m.product !== current.product ||
    m.domain !== current.domain ||
    m.channel !== current.channel ||
    canonical(m.target) !== canonical(current.target)
  )
    throw new Error('incompatible-target');
  const version = (v: string) => {
    if (!/^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/.test(v))
      throw new Error('unsupported-version');
    return v
      .split('.')
      .map((p) => p.padStart(9, '0'))
      .join('');
  };
  if (version(m.version) < version(current.version)) throw new Error('version-downgrade');
  if (
    m.sequence <= current.sequence ||
    current.sequence < m.minimumSequence ||
    m.epoch !== current.epoch
  )
    throw new Error('sequence-or-epoch');
  if (
    current.schema < m.data.min ||
    current.schema > m.data.max ||
    !m.data.reversible ||
    m.data.next < current.schema
  )
    throw new Error('migration-blocked');
  if (
    m.dependencies.some(
      (dep) => !current.dependencies.some((d) => d.id === dep.id && dep.version === d.version),
    )
  )
    throw new Error('dependency-mismatch');
  const bytes = [
    current.availableBytes,
    current.backupBytes,
    current.recoveryBytes,
    ...current.parts.map((p) => p.size),
  ];
  for (const n of bytes) positive(n, 0);
  const requiredBytes = m.requiredBytes + bytes.slice(1).reduce((a, b) => a + b, 0);
  if (!Number.isSafeInteger(requiredBytes) || requiredBytes > current.availableBytes)
    throw new Error('insufficient-space');
  const before = current.parts;
  if (before.length !== m.artifacts.length || !compatible(before))
    throw new Error('invalid-inventory');
  const after = before.map((p) => {
    const next = m.artifacts.find((a) => a.role === p.role);
    if (!next || next.hardware !== p.hardware || next.securityVersion !== p.securityVersion)
      throw new Error('part-or-security-floor');
    return next;
  });
  if (new Set(before.map((p) => p.role)).size !== before.length || !compatible(after))
    throw new Error('incompatible-parts');
  const seen = new Set<number>();
  function path(mask: number): string[] | undefined {
    if (mask === (1 << after.length) - 1) return [];
    if (seen.has(mask)) return;
    seen.add(mask);
    for (let i = 0; i < after.length; i++) {
      const next = mask | (1 << i);
      if (next === mask || !compatible(before.map((p, j) => (next & (1 << j) ? after[j] : p))))
        continue;
      const rest = path(next);
      if (rest) return [after[i].role, ...rest];
    }
  }
  const order = path(0);
  if (!order) throw new Error('no-compatible-path');
  return { order, requiredBytes };
}

export interface UpdatePolicy {
  paused: boolean;
  automatic: boolean;
  startUtcMinute: number;
  endUtcMinute: number;
  rolloutPercent: number;
}
export function eligible(policy: UpdatePolicy, manual: boolean, bucket: number, now: number) {
  if (
    policy.paused ||
    !Number.isSafeInteger(now) ||
    now <= 0 ||
    !Number.isInteger(bucket) ||
    bucket < 0 ||
    bucket >= 100 ||
    !Number.isInteger(policy.rolloutPercent) ||
    policy.rolloutPercent > 100 ||
    bucket >= policy.rolloutPercent
  )
    return false;
  if (manual) return true;
  const { startUtcMinute: start, endUtcMinute: end } = policy;
  if (!policy.automatic || ![start, end].every((n) => Number.isInteger(n) && n >= 0 && n < 1440))
    return false;
  const minute = Math.floor(now / 60000) % 1440;
  return (
    start === end ||
    (start < end ? minute >= start && minute < end : minute >= start || minute < end)
  );
}

// Optional extension for the existing Updates list and operation endpoints.
export interface UpdateProgress {
  readonly operationId?: string;
  readonly updateRevision?: number;
  readonly updatePhase?: string;
  readonly updateStatus?: 'running' | 'completed' | 'failed' | 'interrupted';
  readonly updateErrorCode?: string;
  readonly release?: {
    readonly domain: TrustDomain;
    readonly channel: string;
    readonly simulated: boolean;
    readonly buildId: string;
    readonly commit: string;
    readonly sequence: number;
    readonly keyGeneration: number;
    readonly bytes: number;
    readonly verified: boolean;
    readonly board: string;
    readonly parts: readonly { hardware: string; abi: number; sha256: string }[];
  };
}
