/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  AutonomousNetworkRecoveryManager,
  HausNetworkScheduler,
  UnifiedDeviceStateCache,
  UnifiedDiscoveryCoordinator,
} from '../../../packages/core/dist/index.js';
import { cache } from './sdk.ts';

function parseArg(flag: string, fallback: string): string {
  const idx = process.argv.indexOf(flag);
  return idx >= 0 && process.argv[idx + 1] ? process.argv[idx + 1]! : fallback;
}

const hours = Math.max(1, Number.parseInt(parseArg('--hours', '24'), 10) || 24);
const devices = Math.max(10, Number.parseInt(parseArg('--devices', '100'), 10) || 100);
const outPath = parseArg('--out', join(cache, `soak-${hours}h-${devices}d.json`));

let simMs = 1_000_000;
const stateCache = new UnifiedDeviceStateCache({ now: () => simMs, maxReplayEntries: 4096 });
const scheduler = new HausNetworkScheduler({ now: () => simMs, stateCache });
const recovery = new AutonomousNetworkRecoveryManager({ now: () => simMs, seed: 2026 });
const discovery = new UnifiedDiscoveryCoordinator({ now: () => simMs });

recovery.beginConnect();
recovery.onIpAcquired(true);

for (let i = 0; i < devices; i++) {
  const ep = `ep_${i}`;
  stateCache.applyReported(ep, {
    state: 'on',
    brightness: 180,
    temp_c: 21.5,
    voltage: 230,
  });
  scheduler.registerPollingTarget({
    targetId: `poll_${i}`,
    endpointId: ep,
    integrationId: i % 5 === 0 ? 'tuya' : 'shelly',
    lane: i % 5 === 0 ? 'cloud' : 'lan',
    safetyCritical: i === 0,
    pushCapable: i % 3 !== 0,
  });
}

const totalMinutes = hours * 60;
let reconnectEvents = 0;
let wanOutages = 0;
let stateTicks = 0;

const wallStart = Date.now();
const memStart = process.memoryUsage().heapUsed;

for (let min = 0; min < totalMinutes; min++) {
  simMs += 60_000;

  // Periodic fault injections every ~6h (WAN) and ~12h (Wi-Fi disconnect/reconnect)
  if (min > 0 && min % 360 === 0) {
    wanOutages += 1;
    recovery.onWanProbeResult(false);
    scheduler.setWanOnline(false);
  } else if (min > 0 && min % 360 === 15) {
    recovery.onWanProbeResult(true);
    scheduler.setWanOnline(true);
  }

  if (min > 0 && min % 720 === 0) {
    reconnectEvents += 1;
    recovery.onDisconnectOrFailure('roaming_ap_switch');
    discovery.markNetworkChanged();
  } else if (min > 0 && min % 720 === 2) {
    recovery.onWifiAssociated();
    recovery.onIpAcquired(scheduler.isWanOnline());
  }

  // Update 5% active devices per minute + inject 1 duplicate/unchanged check
  for (let s = 0; s < Math.max(1, Math.floor(devices * 0.05)); s++) {
    const idx = (min * 7 + s) % devices;
    stateCache.applyReported(`ep_${idx}`, { brightness: 100 + ((min + s) % 150) });
    stateTicks += 1;
  }
  stateCache.applyReported('ep_0', { temp_c: 21.5 });
}

const memEnd = process.memoryUsage().heapUsed;
const report = {
  mode: 'ACCELERATED_VIRTUAL_TIME_SOAK',
  simulatedHours: hours,
  devices,
  wallDurationMs: Date.now() - wallStart,
  stateTicks,
  reconnectEvents,
  wanOutages,
  heapStartBytes: memStart,
  heapEndBytes: memEnd,
  heapDeltaBytes: memEnd - memStart,
  syncMetrics: stateCache.getMetrics(),
  recoveryTelemetry: recovery.getTelemetry(),
};

writeFileSync(outPath, JSON.stringify(report, null, 2));
console.log(`PHASE77_SOAK_${hours}H=${JSON.stringify(report)}`);
