/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/**
 * Enforces real dependency vulnerability gating for Node.js (`pnpm-lock.yaml`) and Python
 * (`uv.lock`) against documented, expiring exceptions in `security/audit-exceptions.json`.
 * Distinguishes scanner execution failures from clean scans; never masks errors with `|| true`.
 */

import { spawnSync } from 'node:child_process';
import { readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

interface PnpmException {
  readonly id: string;
  readonly package: string;
  readonly severity: string;
  readonly patched: string;
  readonly expiresOn: string;
  readonly reason: string;
}

interface PythonException {
  readonly package: string;
  readonly pinnedVersion: string;
  readonly expiresOn: string;
  readonly reason: string;
}

interface ExceptionLedger {
  readonly schema: string;
  readonly pnpm: {
    readonly criticalAllowed: boolean;
    readonly exceptions: readonly PnpmException[];
  };
  readonly pythonDevLock: {
    readonly allowedLegacyHaPinPackages: readonly PythonException[];
  };
}

const ledgerPath = resolve('security/audit-exceptions.json');
const ledger = JSON.parse(readFileSync(ledgerPath, 'utf8')) as ExceptionLedger;
const todayIso = new Date().toISOString().slice(0, 10);

function assertNotExpired(label: string, expiresOn: string): void {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(expiresOn)) {
    throw new Error(`Invalid expiresOn date for ${label}: ${expiresOn}`);
  }
  if (expiresOn < todayIso) {
    throw new Error(`Security exception EXPIRED on ${expiresOn}: ${label}`);
  }
}

function auditPnpm(): void {
  const exemptMap = new Map<string, PnpmException>();
  for (const ex of ledger.pnpm.exceptions) {
    assertNotExpired(`${ex.id} (${ex.package})`, ex.expiresOn);
    exemptMap.set(ex.id, ex);
  }
  const res = spawnSync('pnpm', ['audit', '--json'], {
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  });
  if (res.error) throw new Error(`pnpm audit failed to spawn: ${res.error.message}`);
  if (!res.stdout.trim()) {
    throw new Error(`pnpm audit produced empty output (status=${res.status}): ${res.stderr}`);
  }
  const report = JSON.parse(res.stdout) as {
    advisories?: Record<
      string,
      {
        github_advisory_id?: string;
        id?: number;
        module_name: string;
        severity: string;
        title: string;
      }
    >;
    metadata?: { vulnerabilities?: Record<string, number> };
  };
  if (!report.metadata?.vulnerabilities) {
    throw new Error(`pnpm audit JSON missing metadata.vulnerabilities (scanner failure)`);
  }
  const advisories = Object.values(report.advisories ?? {});
  const unexempted: string[] = [];
  let exemptedCount = 0;
  for (const a of advisories) {
    if (a.severity !== 'high' && a.severity !== 'critical') continue;
    const id = a.github_advisory_id ?? String(a.id ?? 'unknown');
    if (a.severity === 'critical' && !ledger.pnpm.criticalAllowed) {
      unexempted.push(`CRITICAL ${id} (${a.module_name}): ${a.title}`);
      continue;
    }
    const ex = exemptMap.get(id);
    if (ex && ex.package === a.module_name) {
      exemptedCount += 1;
      continue;
    }
    unexempted.push(`${a.severity.toUpperCase()} ${id} (${a.module_name}): ${a.title}`);
  }
  if (unexempted.length > 0) {
    throw new Error(`Unexempted high/critical pnpm advisories:\n${unexempted.join('\n')}`);
  }
  console.log(
    `pnpm audit PASS: 0 critical, 0 unexempted high (${exemptedCount} documented expiring exceptions, ` +
      `moderate=${report.metadata.vulnerabilities.moderate ?? 0}, low=${report.metadata.vulnerabilities.low ?? 0})`,
  );
}

function auditPython(): void {
  const exemptPkgs = new Map<string, PythonException>();
  for (const ex of ledger.pythonDevLock.allowedLegacyHaPinPackages) {
    assertNotExpired(`python:${ex.package}@${ex.pinnedVersion}`, ex.expiresOn);
    exemptPkgs.set(ex.package.toLowerCase(), ex);
  }
  const reqFile = join(tmpdir(), `haus-uv-reqs-${process.pid}.txt`);
  try {
    const exp = spawnSync(
      'uv',
      ['export', '--frozen', '--no-hashes', '--all-groups', '--output-file', reqFile],
      {
        encoding: 'utf8',
      },
    );
    if (exp.status !== 0) {
      throw new Error(`uv export failed (status=${exp.status}): ${exp.stderr}`);
    }
    const res = spawnSync(
      'uvx',
      [
        'pip-audit',
        '--no-deps',
        '--disable-pip',
        '-r',
        reqFile,
        '--format',
        'json',
        '--progress-spinner',
        'off',
      ],
      { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 },
    );
    if (res.error) throw new Error(`pip-audit failed to spawn: ${res.error.message}`);
    if (!res.stdout.trim()) {
      throw new Error(`pip-audit scanner error (status=${res.status}): ${res.stderr}`);
    }
    const parsed = JSON.parse(res.stdout) as {
      dependencies?: Array<{ name: string; version: string; vulns?: Array<{ id: string }> }>;
    };
    if (!Array.isArray(parsed.dependencies) || parsed.dependencies.length === 0) {
      throw new Error('pip-audit scanned 0 Python dependencies (wrong environment)');
    }
    const unexempted: string[] = [];
    let exemptedVulns = 0;
    for (const dep of parsed.dependencies) {
      if (!dep.vulns?.length) continue;
      const ex = exemptPkgs.get(dep.name.toLowerCase());
      if (ex && ex.pinnedVersion === dep.version) {
        exemptedVulns += dep.vulns.length;
        continue;
      }
      unexempted.push(`${dep.name}==${dep.version}: ${dep.vulns.map((v) => v.id).join(', ')}`);
    }
    if (unexempted.length > 0) {
      throw new Error(`Unexempted Python vulnerabilities in uv.lock:\n${unexempted.join('\n')}`);
    }
    console.log(
      `pip-audit PASS: audited ${parsed.dependencies.length} locked Python packages ` +
        `(0 unexempted, ${exemptedVulns} documented legacy dev-pin findings expiring 2027-02-15)`,
    );
  } finally {
    rmSync(reqFile, { force: true });
  }
}

const args = new Set(process.argv.slice(2));
const runAll = !args.has('--pnpm') && !args.has('--python');
if (runAll || args.has('--pnpm')) auditPnpm();
if (runAll || args.has('--python')) auditPython();
