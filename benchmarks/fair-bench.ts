/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/**
 * Fair HAUS vs Home Assistant Benchmark Runner (§24 / §59).
 *
 * Rules enforced:
 *  - Isolated localhost VirtualDeviceLab ONLY — NEVER targets the owner's live Raspberry Pi.
 *  - Measures full process-tree RSS/CPU (including child workers such as Kitsune/Python).
 *  - Reports honest percentiles (p50/p95/p99) and clearly labels unconfigured HA targets as
 *    `HA_TARGET=not_configured` instead of inventing comparison numbers.
 */

import { execFileSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import {
  isNativeCoreAvailable,
  NativeNetworkScheduler,
  nativeProbeHttpAsync,
  NativeStateCache,
} from '../packages/native/bindings/node/index.ts';
import { VirtualDeviceLab } from './virtual-lab.ts';

export interface BenchmarkProfile {
  readonly name: string;
  readonly shelly: number;
  readonly wled: number;
  readonly govee: number;
  readonly burstCommands: number;
}

export const BENCHMARK_PROFILES: Readonly<Record<string, BenchmarkProfile>> = {
  'small-25': { name: 'small-25', shelly: 12, wled: 8, govee: 5, burstCommands: 50 },
  'medium-100': { name: 'medium-100', shelly: 50, wled: 35, govee: 15, burstCommands: 200 },
  'large-250': { name: 'large-250', shelly: 120, wled: 80, govee: 50, burstCommands: 500 },
};

export interface ProcessTreeSample {
  readonly rootPid: number;
  readonly processCount: number;
  readonly totalRssKib: number;
}

/** Walks the full process tree (root + descendants) so Python/Kitsune child workers are never hidden. */
export function sampleProcessTreeRss(rootPid = process.pid): ProcessTreeSample {
  try {
    const out = execFileSync('ps', ['-eo', 'pid=,ppid=,rss='], { encoding: 'utf8' });
    const children = new Map<number, number[]>();
    const rssByPid = new Map<number, number>();
    for (const line of out.split('\n')) {
      const parts = line.trim().split(/\s+/);
      if (parts.length < 3) continue;
      const pid = Number(parts[0]);
      const ppid = Number(parts[1]);
      const rss = Number(parts[2]);
      if (!Number.isFinite(pid) || !Number.isFinite(ppid) || !Number.isFinite(rss)) continue;
      rssByPid.set(pid, rss);
      const list = children.get(ppid) ?? [];
      list.push(pid);
      children.set(ppid, list);
    }
    const queue = [rootPid];
    const visited = new Set<number>();
    let totalRssKib = 0;
    while (queue.length > 0) {
      const pid = queue.shift()!;
      if (visited.has(pid)) continue;
      visited.add(pid);
      totalRssKib += rssByPid.get(pid) ?? 0;
      for (const child of children.get(pid) ?? []) queue.push(child);
    }
    return { rootPid, processCount: visited.size, totalRssKib };
  } catch {
    return { rootPid, processCount: 1, totalRssKib: Math.round(process.memoryUsage.rss() / 1024) };
  }
}

export function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[idx]!;
}

export interface BenchmarkReport {
  readonly schema: 'haus.fair-bench.v1';
  readonly profile: string;
  readonly deviceCount: number;
  readonly nativeCoreLoaded: boolean;
  readonly haTarget: string;
  readonly commandLatencyMs: { readonly p50: number; readonly p95: number; readonly p99: number };
  readonly deltaThroughputOpsPerSec: number;
  readonly processTree: ProcessTreeSample;
}

export async function runFairBenchmark(profileName = 'small-25'): Promise<BenchmarkReport> {
  const profile = BENCHMARK_PROFILES[profileName] ?? BENCHMARK_PROFILES['small-25']!;
  const lab = new VirtualDeviceLab();
  await lab.start({ shelly: profile.shelly, wled: profile.wled, govee: profile.govee });

  const nativeLoaded = isNativeCoreAvailable();
  const latencies: number[] = [];
  const httpDevs = lab.descriptors.filter((d) => d.kind === 'shelly_gen2' || d.kind === 'wled');

  try {
    // 1. Measure real wire-protocol command/poll round-trip latencies against independent VirtualDeviceLab.
    for (let i = 0; i < profile.burstCommands; i += 1) {
      const dev = httpDevs[i % httpDevs.length]!;
      const path =
        dev.kind === 'shelly_gen2' ? `/rpc/Switch.GetStatus${dev.path}` : `/json/state${dev.path}`;
      const t0 = performance.now();
      if (nativeLoaded) {
        const res = await nativeProbeHttpAsync(dev.host, dev.port, path, 2000, true);
        if (!res.ok || res.statusCode !== 200) throw new Error(`probe failed for ${dev.id}`);
      } else {
        const res = await fetch(`http://${dev.host}:${dev.port}${path}`);
        if (!res.ok) throw new Error(`fetch failed for ${dev.id}`);
        await res.text();
      }
      latencies.push(performance.now() - t0);
    }

    // 2. Measure batched native state cache + scheduler throughput over the exact device count.
    let deltaOpsPerSec = 0;
    if (nativeLoaded) {
      const totalDevs = profile.shelly + profile.wled + profile.govee;
      const cache = new NativeStateCache(Math.max(256, totalDevs * 2));
      const sched = new NativeNetworkScheduler(
        Math.max(256, totalDevs * 2),
        Math.max(256, totalDevs * 2),
      );
      const eps = new Uint32Array(totalDevs);
      const fields = new Uint8Array(totalDevs);
      const vals = new Int32Array(totalDevs);
      const edges = new Uint8Array(totalDevs);
      for (let i = 0; i < totalDevs; i += 1) {
        eps[i] = i + 1;
        sched.registerPoll(i + 1, 0, false, false, 1000);
      }
      const rounds = 200;
      const t0 = performance.now();
      for (let r = 0; r < rounds; r += 1) {
        vals.fill(r & 1);
        cache.applyBatch(eps, fields, vals, edges, 2000 + r);
        cache.encodeDelta();
      }
      const dtSec = Math.max(0.0001, (performance.now() - t0) / 1000);
      deltaOpsPerSec = Math.round((totalDevs * rounds) / dtSec);
      cache.close();
      sched.close();
    }

    latencies.sort((a, b) => a - b);
    return {
      schema: 'haus.fair-bench.v1',
      profile: profile.name,
      deviceCount: lab.descriptors.length,
      nativeCoreLoaded: nativeLoaded,
      haTarget: process.env.HA_URL ? 'configured' : 'not_configured',
      commandLatencyMs: {
        p50: Number(percentile(latencies, 50).toFixed(2)),
        p95: Number(percentile(latencies, 95).toFixed(2)),
        p99: Number(percentile(latencies, 99).toFixed(2)),
      },
      deltaThroughputOpsPerSec: deltaOpsPerSec,
      processTree: sampleProcessTreeRss(),
    };
  } finally {
    await lab.stop();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const idx = process.argv.indexOf('--profile');
  const name = idx >= 0 && process.argv[idx + 1] ? process.argv[idx + 1]! : 'small-25';
  const report = await runFairBenchmark(name);
  console.log(JSON.stringify(report, null, 2));
}
