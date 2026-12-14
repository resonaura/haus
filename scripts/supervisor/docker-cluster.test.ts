/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { canonical, type ReleaseInventory } from '../../packages/core/src/protocol/releases.ts';
import { publish } from '../updates/publish.ts';
import { devSigner, digest, enroll, rotateDev } from '../updates/trust.ts';
import {
  RollingClusterUpdater,
  type ClusterNodeLeaseSnapshot,
  type ClusterRolloutPort,
} from './cluster.ts';
import {
  composeHasNoSocketProxy,
  DockerComposeSupervisor,
  formatPinnedImageRef,
  type DockerCommandPort,
  type DockerContainerInspection,
} from './docker.ts';

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

async function makeTemp(prefix: string): Promise<string> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), prefix)));
  tempDirs.push(dir);
  return dir;
}

function dockerInventory(arch: string, domain: 'dev' | 'production' = 'dev'): ReleaseInventory {
  return {
    product: 'docker',
    domain,
    channel: domain,
    target: { board: 'hub-docker', os: 'linux', arch, runtime: 'docker', protocol: 1 },
    sequence: 0,
    version: '0.3.76',
    epoch: 0,
    schema: 1,
    dependencies: [],
    availableBytes: 1024 ** 3,
    backupBytes: 0,
    recoveryBytes: 0,
    parts: [
      {
        role: 'oci-provenance',
        hardware: arch,
        abi: 1,
        requires: [],
        securityVersion: 0,
        size: 0,
        sha256: '',
      },
    ],
  };
}

async function publishDockerBundle(opts: {
  readonly repoDir: string;
  readonly signer: ReturnType<typeof devSigner>;
  readonly spec: ReleaseInventory;
  readonly sequence: number;
  readonly version: string;
  readonly now: number;
  readonly repository: string;
  readonly imageDigest: string;
  readonly provenanceArch?: string;
}): Promise<string> {
  // First compute a temporary provenance file whose commit/buildId match the signed manifest.
  // Because publish() generates a fresh randomUUID buildId, write provenance with a known
  // helper that builds the bundle and signs it consistently.
  const scratch = await makeTemp('haus-oci-');
  const provFile = join(scratch, 'provenance.json');
  const fakeCommit = readFileSync(resolve('.git/HEAD'), 'utf8').trim();
  void fakeCommit;
  const provPlaceholder = canonical({
    schema: 'haus.oci.provenance.v1',
    repository: opts.repository,
    digest: opts.imageDigest,
    os: 'linux',
    architecture: opts.provenanceArch ?? opts.spec.target.arch,
    commit: '0'.repeat(40),
    buildId: 'placeholder',
  });
  await writeFile(provFile, provPlaceholder, { mode: 0o600 });
  const initialBundle = await publish(
    opts.repoDir,
    opts.signer,
    opts.spec,
    [
      {
        role: 'oci-provenance',
        hardware: opts.spec.target.arch,
        abi: 1,
        requires: [],
        securityVersion: 0,
        source: provFile,
      },
    ],
    opts.sequence,
    opts.version,
    opts.now,
    'Docker OCI ' + opts.version,
    { image: opts.imageDigest },
    { digest: opts.imageDigest, provenanceSha256: digest(provPlaceholder) },
  );
  // Read generated manifest commit/buildId from envelope, rebuild exact matching provenance bundle.
  const envelope = JSON.parse(await readFile(join(initialBundle, 'manifest.json'), 'utf8')) as {
    manifest: {
      commit: string;
      buildId: string;
      releaseId: string;
      timestamp: number;
      expires: number;
      keyGeneration: number;
    };
  };
  const signedManifest = envelope.manifest;
  const exactProv = canonical({
    schema: 'haus.oci.provenance.v1',
    repository: opts.repository,
    digest: opts.imageDigest,
    os: 'linux',
    architecture: opts.provenanceArch ?? opts.spec.target.arch,
    commit: signedManifest.commit,
    buildId: signedManifest.buildId,
  });
  const exactProvSha = digest(exactProv);
  const exactBundle = await makeTemp('haus-oci-signed-');
  const part = {
    role: 'oci-provenance',
    hardware: opts.spec.target.arch,
    abi: 1,
    requires: [],
    securityVersion: 0,
    size: Buffer.byteLength(exactProv),
    sha256: exactProvSha,
  };
  const sbom = canonical({
    schema: 'haus.dev.inventory.v1',
    image: opts.imageDigest,
    artifacts: [part],
  });
  await writeFile(join(exactBundle, exactProvSha), exactProv, { mode: 0o600 });
  await writeFile(join(exactBundle, 'sbom.json'), sbom, { mode: 0o600 });
  const manifestBody = {
    schema: 'haus.release.v1' as const,
    product: 'docker' as const,
    domain: opts.spec.domain,
    channel: opts.spec.channel,
    releaseId: signedManifest.releaseId,
    buildId: signedManifest.buildId,
    sequence: opts.sequence,
    version: opts.version,
    commit: signedManifest.commit,
    dirty: true,
    timestamp: signedManifest.timestamp,
    expires: signedManifest.expires,
    keyGeneration: signedManifest.keyGeneration,
    target: opts.spec.target,
    minimumSequence: 0,
    epoch: 0,
    data: { min: 1, max: 1, next: 1, reversible: true },
    dependencies: [],
    oci: { digest: opts.imageDigest, provenanceSha256: exactProvSha },
    requiredBytes: part.size + Buffer.byteLength(sbom) + 65536,
    changelog: 'Docker OCI ' + opts.version,
    sbomSha256: digest(sbom),
  };
  await writeFile(
    join(exactBundle, 'manifest.json'),
    opts.signer.signRelease(manifestBody, [part]),
    {
      mode: 0o600,
    },
  );
  return exactBundle;
}

describe('P74-C2 Docker/Compose OCI supervisor', () => {
  const repo = 'ghcr.io/resonaura/haus/hub';
  const prevDigest = 'sha256:' + '1'.repeat(64);
  const nextDigest = 'sha256:' + '2'.repeat(64);
  const badDigest = 'sha256:' + '3'.repeat(64);

  const baseInspection = (imageDigest: string): DockerContainerInspection => ({
    running: true,
    imageDigest,
    mounts: [
      { source: 'haus-hub-data', destination: '/data', readOnly: false },
      { source: '/run/secrets/haus_key', destination: '/run/secrets/haus_key', readOnly: true },
    ],
    ports: ['8790/tcp', '4287/tcp', '1883/tcp'],
    envKeys: ['HAUS_DATA_DIR', 'HAUS_NODE_KEY', 'PORT'],
    secrets: ['/run/secrets/haus_key'],
    restartPolicy: 'unless-stopped',
  });

  it('rejects socket proxies and unpinned tags, verifies repo compose files, and retains bindings/volumes/env/secrets', async () => {
    assert.equal(
      composeHasNoSocketProxy(readFileSync(resolve('apps/hub/deploy/hub/compose.yaml'), 'utf8')),
      true,
    );
    assert.equal(
      composeHasNoSocketProxy(readFileSync(resolve('apps/hub/deploy/compose.yaml'), 'utf8')),
      true,
    );
    assert.equal(composeHasNoSocketProxy('image: tecnativa/docker-socket-proxy:latest'), false);
    assert.throws(
      () => formatPinnedImageRef(repo + ':latest', nextDigest),
      /invalid-oci-repository/,
    );
    assert.throws(() => formatPinnedImageRef(repo, 'latest'), /invalid-oci-digest/);

    const work = await makeTemp('haus-docker-sup-');
    const keysDir = join(work, 'keys');
    const repoDir = join(work, 'repo');
    const projectDir = join(work, 'project');
    await writeFile(join(work, 'keep'), '');
    const secret = randomBytes(32);
    let clockMs = Date.now() - 60_000;
    const cert = rotateDev(keysDir, secret, clockMs);
    enroll(join(work, 'enrolled.json'), cert, cert.root, 'dev', clockMs);
    const signer = devSigner(keysDir, secret, clockMs);
    const spec = dockerInventory('arm64');

    const pulledRefs: string[] = [];
    let currentContainer = baseInspection(prevDigest);
    let dropMountForDigest = '';
    let healthyDigest = prevDigest;
    let activeBuild = { version: '0.3.76', buildId: 'pre-existing', releaseId: 'pre-existing' };

    const dockerPort: DockerCommandPort = {
      async pullByDigest(ref) {
        assert.match(ref, /@sha256:[a-f0-9]{64}$/);
        pulledRefs.push(ref);
      },
      async inspectImage(ref) {
        return { repoDigests: [ref], architecture: 'arm64', os: 'linux' };
      },
      async inspectService() {
        return currentContainer;
      },
      async applyComposeOverride(dir, _compose, override) {
        const text = await readFile(join(dir, override), 'utf8');
        const img = /image:\s*"([^"]+)"/.exec(text)?.[1] ?? '';
        const dig = img.slice(img.indexOf('@') + 1);
        const buildId = /HAUS_BUILD_ID:\s*"([^"]+)"/.exec(text)?.[1] ?? '';
        const releaseId = /HAUS_RELEASE_ID:\s*"([^"]+)"/.exec(text)?.[1] ?? '';
        const version = /HAUS_VERSION:\s*"([^"]+)"/.exec(text)?.[1] ?? '';
        activeBuild = { version, buildId, releaseId };
        const nextState = baseInspection(dig);
        currentContainer =
          dig === dropMountForDigest
            ? { ...nextState, mounts: nextState.mounts.slice(0, 1), secrets: [] }
            : nextState;
      },
      async stopService() {
        currentContainer = { ...currentContainer, running: false };
      },
    };

    const project = await makeTemp('haus-docker-proj-');
    void projectDir;
    const sup = new DockerComposeSupervisor({
      stateDir: join(work, 'state'),
      projectDir: project,
      composeFile: 'compose.yaml',
      serviceName: 'haus-hub',
      pinnedRepository: repo,
      expectedArch: 'arm64',
      currentInventory: spec,
      trust: () => cert,
      docker: dockerPort,
      clock: () => (clockMs += 100),
      probeHealth: async (expected) => ({
        ok: currentContainer.running && currentContainer.imageDigest === healthyDigest,
        status: 'ok',
        version: activeBuild.version,
        buildId: activeBuild.buildId,
        releaseId: activeBuild.releaseId,
        error: expected.imageDigest !== healthyDigest ? 'unhealthy-digest' : undefined,
      }),
    });

    // Reject architecture mismatch in provenance before pulling.
    const wrongArchBundle = await publishDockerBundle({
      repoDir,
      signer,
      spec,
      sequence: 1,
      version: '0.3.77',
      now: clockMs,
      repository: repo,
      imageDigest: nextDigest,
      provenanceArch: 'amd64',
    });
    await assert.rejects(sup.apply(wrongArchBundle), /oci-arch-mismatch/);
    assert.equal(pulledRefs.length, 0);

    // Valid digest-pinned upgrade succeeds and retains every mount/port/env/secret.
    const goodBundle = await publishDockerBundle({
      repoDir,
      signer,
      spec,
      sequence: 1,
      version: '0.3.77',
      now: clockMs,
      repository: repo,
      imageDigest: nextDigest,
    });
    healthyDigest = nextDigest;
    const state1 = await sup.apply(goodBundle);
    assert.equal(state1.status, 'committed');
    assert.equal(state1.active?.imageDigest, nextDigest);
    assert.deepEqual(pulledRefs, [repo + '@' + nextDigest]);

    // Dropped secret/mount on candidate triggers automatic Dev rollback to previous pinned digest.
    const badBundle = await publishDockerBundle({
      repoDir,
      signer,
      spec,
      sequence: 2,
      version: '0.3.78',
      now: clockMs,
      repository: repo,
      imageDigest: badDigest,
    });
    dropMountForDigest = badDigest;
    const state2 = await sup.apply(badBundle);
    assert.equal(state2.status, 'rolled_back');
    assert.equal(state2.active?.imageDigest, nextDigest);
    assert.equal(currentContainer.imageDigest, nextDigest);
    assert.deepEqual(currentContainer.secrets, ['/run/secrets/haus_key']);

    // Manual rollback policy stops failed candidate into recovery_required (no silent auto-rollback).
    const manualSup = new DockerComposeSupervisor({
      stateDir: join(work, 'state-manual'),
      projectDir: project,
      composeFile: 'compose.yaml',
      serviceName: 'haus-hub',
      pinnedRepository: repo,
      expectedArch: 'arm64',
      currentInventory: spec,
      trust: () => cert,
      docker: dockerPort,
      rollbackPolicy: 'manual',
      clock: () => (clockMs += 100),
      probeHealth: async (expected) => ({
        ok: currentContainer.running && currentContainer.imageDigest === healthyDigest,
        status: 'ok',
        version: activeBuild.version,
        buildId: activeBuild.buildId,
        releaseId: activeBuild.releaseId,
        error: expected.imageDigest !== healthyDigest ? 'unhealthy-digest' : undefined,
      }),
    });
    const mState = await manualSup.apply(badBundle);
    assert.equal(mState.status, 'recovery_required');
    assert.equal(currentContainer.running, false);
  });
});

describe('P74-C2 cluster one-node-at-a-time rolling updater', () => {
  it('rolls secondaries before coordinator, drains movable leases, pauses on single-copy leases, resumes cleanly, and halts on failure', async () => {
    const stateDir = await makeTemp('haus-cluster-rollout-');
    const nodes = new Map<string, ClusterNodeLeaseSnapshot>([
      [
        'coord-1',
        {
          nodeId: 'coord-1',
          role: 'coordinator',
          online: true,
          protocol: 1,
          activeLeases: [],
          movableLeases: [],
          singleCopyWorkloads: [],
          exclusiveRadios: [],
        },
      ],
      [
        'worker-a',
        {
          nodeId: 'worker-a',
          role: 'node',
          online: true,
          protocol: 1,
          activeLeases: ['cam-front'],
          movableLeases: ['cam-front'],
          singleCopyWorkloads: [],
          exclusiveRadios: [],
        },
      ],
      [
        'worker-b',
        {
          nodeId: 'worker-b',
          role: 'node',
          online: true,
          protocol: 1,
          activeLeases: ['zigbee-coord'],
          movableLeases: [],
          singleCopyWorkloads: [],
          exclusiveRadios: ['zigbee'],
        },
      ],
    ]);

    const order: string[] = [];
    let inFlight = 0;
    let maxConcurrency = 0;
    const drained: string[] = [];
    let failNodeId = '';

    const port: ClusterRolloutPort = {
      async inspectNode(id) {
        const snap = nodes.get(id);
        if (!snap) throw new Error('unknown-node');
        return snap;
      },
      async drainNode(id) {
        drained.push(id);
        const cur = nodes.get(id)!;
        nodes.set(id, { ...cur, activeLeases: [], movableLeases: [] });
        return { drained: true, remainingLeases: [] };
      },
      async applyNodeUpdate(id) {
        inFlight++;
        maxConcurrency = Math.max(maxConcurrency, inFlight);
        order.push(id);
        try {
          if (id === failNodeId) {
            return { ok: false, status: 'rolled_back', error: 'health-failed' };
          }
          return { ok: true, status: 'committed', buildId: 'build-99', releaseId: 'hub-99' };
        } finally {
          inFlight--;
        }
      },
      async verifyClusterRejoin(_id, expected) {
        return expected.buildId === 'build-99';
      },
    };

    const updater = new RollingClusterUpdater({ stateDir, port });
    const paused = await updater.start({
      nodeIds: ['coord-1', 'worker-b', 'worker-a'],
      targetBuildId: 'build-99',
      targetReleaseId: 'hub-99',
    });
    assert.equal(paused.status, 'paused');
    assert.equal(paused.pausedNodeId, 'worker-b');
    assert.deepEqual(drained, ['worker-a']);
    assert.deepEqual(order, ['worker-a']);
    assert.equal(maxConcurrency, 1);

    // Clear exclusive radio lease on worker-b and resume -> finishes worker-b then coord-1.
    nodes.set('worker-b', {
      ...nodes.get('worker-b')!,
      activeLeases: [],
      exclusiveRadios: [],
    });
    const completed = await updater.resume();
    assert.equal(completed.status, 'completed');
    assert.deepEqual(order, ['worker-a', 'worker-b', 'coord-1']);
    assert.equal(maxConcurrency, 1);

    // Failure on first node immediately halts rollout without touching coordinator.
    const haltDir = await makeTemp('haus-cluster-halt-');
    order.length = 0;
    failNodeId = 'worker-a';
    const updater2 = new RollingClusterUpdater({ stateDir: haltDir, port });
    const halted = await updater2.start({
      nodeIds: ['coord-1', 'worker-a', 'worker-b'],
      targetBuildId: 'build-99',
      targetReleaseId: 'hub-99',
    });
    assert.equal(halted.status, 'halted');
    assert.deepEqual(order, ['worker-a']);
    assert.equal(halted.nodes.find((n) => n.nodeId === 'coord-1')?.state, 'pending');
  });
});
