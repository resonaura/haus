/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { target } from '../boards/profiles.ts';
import { cache, root } from './sdk.ts';

export interface TargetBudget {
  readonly product: 'nano' | 'mini';
  readonly chip: string;
  readonly maxBinBytes: number;
  readonly minOtaHeadroomPct: number;
  readonly maxStaticDramBytes?: number;
  readonly maxStaticIramBytes?: number;
  readonly maxStaticDiramBytes?: number;
  readonly maxBssBytes: number;
  readonly runtimeTargets?: {
    readonly minFreeInternalBytes: number;
    readonly minLargestBlockBytes: number;
    readonly maxFragmentationPct: number;
    readonly maxBootMs: number;
    readonly maxP95CommandMs: number;
    readonly maxAutomationLatencyMs: number;
    readonly minFreePsramBytes?: number;
  };
  readonly hilSoakHours?: readonly number[];
}

export interface BudgetFile {
  readonly schema: 'haus.embedded.budget.v1';
  readonly targets: Readonly<Record<string, TargetBudget>>;
}

export interface ParsedSize {
  readonly staticDramBytes?: number;
  readonly staticIramBytes?: number;
  readonly staticDiramBytes?: number;
  readonly bssBytes: number;
}

function matchBytes(text: string, pattern: RegExp): number | undefined {
  const match = pattern.exec(text);
  return match ? Number(match[1]) : undefined;
}

export function parseSizeReport(text: string): ParsedSize {
  const staticDramBytes = matchBytes(text, /Used static DRAM:\s+(\d+)\s+bytes/);
  const staticIramBytes = matchBytes(text, /Used static IRAM:\s+(\d+)\s+bytes/);
  const staticDiramBytes = matchBytes(text, /Used stat D\/IRAM:\s+(\d+)\s+bytes/);
  const bssBytes = matchBytes(text, /\.bss\s+size:\s+(\d+)\s+bytes/);
  if (bssBytes === undefined) throw new Error('Unable to parse .bss size from size.txt');
  if (staticDiramBytes === undefined && staticDramBytes === undefined) {
    throw new Error('Unable to parse static RAM usage from size.txt');
  }
  return {
    ...(staticDramBytes !== undefined ? { staticDramBytes } : {}),
    ...(staticIramBytes !== undefined ? { staticIramBytes } : {}),
    ...(staticDiramBytes !== undefined ? { staticDiramBytes } : {}),
    bssBytes,
  };
}

function checkTarget(name: string, budget: TargetBudget): { line: string; errors: string[] } {
  const dir = join(cache, 'nano-' + name);
  const buildPath = join(dir, 'build.json');
  const sizePath = join(dir, 'size.txt');
  const meta = JSON.parse(readFileSync(buildPath, 'utf8')) as { size: number; chip: string };
  const parsed = parseSizeReport(readFileSync(sizePath, 'utf8'));
  const model = target(name);
  const slotBytes = model.slotKiB * 1024;
  const headroomPct = Number((((slotBytes - meta.size) / slotBytes) * 100).toFixed(1));
  const errors: string[] = [];

  if (meta.chip !== budget.chip) {
    errors.push(`${name}: chip mismatch (${meta.chip} !== ${budget.chip})`);
  }
  if (meta.size > budget.maxBinBytes) {
    errors.push(`${name}: .bin ${meta.size} B > budget ${budget.maxBinBytes} B`);
  }
  if (meta.size > slotBytes) {
    errors.push(`${name}: .bin ${meta.size} B exceeds OTA slot ${slotBytes} B`);
  }
  if (headroomPct < budget.minOtaHeadroomPct) {
    errors.push(`${name}: OTA headroom ${headroomPct}% < budget ${budget.minOtaHeadroomPct}%`);
  }
  if (
    budget.maxStaticDramBytes !== undefined &&
    (parsed.staticDramBytes === undefined || parsed.staticDramBytes > budget.maxStaticDramBytes)
  ) {
    errors.push(
      `${name}: static DRAM ${parsed.staticDramBytes ?? 'missing'} B > budget ${budget.maxStaticDramBytes} B`,
    );
  }
  if (
    budget.maxStaticIramBytes !== undefined &&
    (parsed.staticIramBytes === undefined || parsed.staticIramBytes > budget.maxStaticIramBytes)
  ) {
    errors.push(
      `${name}: static IRAM ${parsed.staticIramBytes ?? 'missing'} B > budget ${budget.maxStaticIramBytes} B`,
    );
  }
  if (
    budget.maxStaticDiramBytes !== undefined &&
    (parsed.staticDiramBytes === undefined || parsed.staticDiramBytes > budget.maxStaticDiramBytes)
  ) {
    errors.push(
      `${name}: static D/IRAM ${parsed.staticDiramBytes ?? 'missing'} B > budget ${budget.maxStaticDiramBytes} B`,
    );
  }
  if (parsed.bssBytes > budget.maxBssBytes) {
    errors.push(`${name}: .bss ${parsed.bssBytes} B > budget ${budget.maxBssBytes} B`);
  }

  const ramLabel =
    parsed.staticDiramBytes !== undefined
      ? `D/IRAM=${parsed.staticDiramBytes}B/${budget.maxStaticDiramBytes}B`
      : `DRAM=${parsed.staticDramBytes}B/${budget.maxStaticDramBytes}B IRAM=${parsed.staticIramBytes}B/${budget.maxStaticIramBytes}B`;
  const line = `${errors.length === 0 ? 'PASS' : 'FAIL'} ${name.padEnd(16)} bin=${meta.size}B/${budget.maxBinBytes}B headroom=${headroomPct}% ${ramLabel} bss=${parsed.bssBytes}B/${budget.maxBssBytes}B`;
  return { line, errors };
}

function main() {
  const args = process.argv.slice(2);
  const requireAll = args.includes('--require-all');
  const explicit = args.filter((arg) => !arg.startsWith('--'));
  const file = JSON.parse(
    readFileSync(join(root, 'firmware/nano/budgets.json'), 'utf8'),
  ) as BudgetFile;
  if (file.schema !== 'haus.embedded.budget.v1') {
    throw new Error('Unexpected budget schema');
  }
  const names = explicit.length > 0 ? explicit : Object.keys(file.targets);
  let checked = 0;
  const failures: string[] = [];

  for (const name of names) {
    const budget = file.targets[name];
    if (!budget) throw new Error('No budget defined for target ' + name);
    const buildPath = join(cache, 'nano-' + name, 'build.json');
    if (!existsSync(buildPath)) {
      if (requireAll || explicit.length > 0) {
        failures.push(`${name}: build artifact missing (${buildPath})`);
      }
      continue;
    }
    const result = checkTarget(name, budget);
    console.log(result.line);
    failures.push(...result.errors);
    checked++;
  }

  if (checked === 0) {
    failures.push('No built firmware targets found under .cache/nano');
  }
  if (failures.length > 0) {
    for (const err of failures) console.error('BUDGET REGRESSION:', err);
    process.exit(1);
  }
  console.log(`Budget check passed for ${checked} target(s).`);
}

if (import.meta.url === `file://${process.argv[1]}`) main();
