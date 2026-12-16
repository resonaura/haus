/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import assert from 'node:assert/strict';
import { runFairBenchmark } from './fair-bench.ts';

const report = await runFairBenchmark('small-25');
assert.equal(report.schema, 'haus.fair-bench.v1');
assert.equal(report.deviceCount, 25);
assert.equal(report.nativeCoreLoaded, true);
assert.ok(
  report.commandLatencyMs.p95 < 100,
  `p95 latency unexpectedly high: ${report.commandLatencyMs.p95}`,
);
assert.ok(
  report.deltaThroughputOpsPerSec > 100_000,
  `delta throughput low: ${report.deltaThroughputOpsPerSec}`,
);
assert.ok(report.processTree.totalRssKib > 0);
console.log(
  `fair benchmark virtual lab: PASS (25 devs, p50=${report.commandLatencyMs.p50}ms, p95=${report.commandLatencyMs.p95}ms, delta=${report.deltaThroughputOpsPerSec} ops/s, treeRSS=${Math.round(report.processTree.totalRssKib / 1024)}MiB)`,
);
