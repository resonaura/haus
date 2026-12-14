/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkImage, inspectOutput, target } from '../boards/profiles.ts';
import { cache, python, root, sdk } from './sdk.ts';

// Unified read-only HIL hardware preparation & diagnostics harness for Haus Nano & Mini.
// NEVER flashes, erases, or programs eFuses.

export interface HardwareProbeReport {
  readonly port: string;
  readonly chip: string;
  readonly revision: number | null;
  readonly flashMiB: number | null;
  readonly secureBoot: string;
  readonly encryption: string;
  readonly secureBootV2Compatible: boolean;
  readonly warnings: readonly string[];
  readonly probedAt: string;
}

export function evaluateSecureBootCompatibility(
  chip: string,
  revision: number | null,
): { compatible: boolean; warning?: string } {
  if (chip === 'esp32') {
    if (revision === null) {
      return {
        compatible: false,
        warning: 'ESP32 silicon revision unknown; Secure Boot v2 requires ESP32 ECO3 (v3.0+).',
      };
    }
    if (revision < 300) {
      return {
        compatible: false,
        warning: `ESP32 rev v${Math.floor(revision / 100)}.${revision % 100} does not support RSA-PSS Secure Boot v2 (requires v3.0+).`,
      };
    }
  }
  return { compatible: true };
}

function esptool(args: string[]): string {
  sdk();
  return execFileSync(python, ['-m', 'esptool', ...args], {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function probePort(port: string): HardwareProbeReport {
  const chipOut = esptool(['--port', port, '--no-stub', 'flash_id']);
  const secOut = esptool(['--port', port, '--no-stub', 'get_security_info']);
  const info = inspectOutput(chipOut + '\n' + secOut);
  const warnings: string[] = [];
  const sbCheck = evaluateSecureBootCompatibility(info.chip, info.revision);
  if (!sbCheck.compatible && sbCheck.warning) warnings.push(sbCheck.warning);
  if (info.encryption === 'Enabled') {
    warnings.push('Flash Encryption is ENABLED: raw flash backup reads ciphertext, not plaintext.');
  }
  if (info.secureBoot === 'Enabled') {
    warnings.push('Secure Boot is ENABLED: Dev unsigned images are strictly rejected.');
  }
  return {
    port,
    chip: info.chip,
    revision: info.revision,
    flashMiB: info.flash,
    secureBoot: info.secureBoot,
    encryption: info.encryption,
    secureBootV2Compatible: sbCheck.compatible,
    warnings,
    probedAt: new Date().toISOString(),
  };
}

function safeBackup(port: string, outDir: string) {
  const probe = probePort(port);
  if (probe.flashMiB === null) {
    throw new Error('Cannot determine flash geometry; aborting backup');
  }
  mkdirSync(outDir, { recursive: true });
  const sizeHex = '0x' + (probe.flashMiB * 1024 * 1024).toString(16);
  const outBin = join(outDir, `${probe.chip}-backup-${Date.now()}.bin`);
  const metaPath = outBin + '.json';
  esptool(['--port', port, 'read_flash', '0x0', sizeHex, outBin]);
  writeFileSync(
    metaPath,
    JSON.stringify(
      {
        ...probe,
        backupPath: outBin,
        bytesRead: probe.flashMiB * 1024 * 1024,
        plaintextValid: probe.encryption === 'Disabled',
      },
      null,
      2,
    ),
  );
  console.log(
    JSON.stringify(
      { status: 'BACKUP_COMPLETE', outBin, metaPath, warnings: probe.warnings },
      null,
      2,
    ),
  );
}

function verifyOrDryRun(name: string, port: string, dryRun: boolean) {
  const probe = probePort(port);
  const model = target(name);
  const binPath = join(cache, 'nano-' + name, 'build', 'nano-' + model.role + '.bin');
  if (!existsSync(binPath)) throw new Error('Build image first: pnpm nano build ' + name);
  const bin = readFileSync(binPath);
  const checked = checkImage(name, bin, {
    chip: probe.chip,
    revision: probe.revision,
    flash: probe.flashMiB,
    secureBoot: probe.secureBoot,
    encryption: probe.encryption,
  });
  const plan = {
    mode: dryRun ? 'DRY_RUN_NO_WRITE' : 'COMPATIBILITY_VERIFIED',
    target: name,
    imageBytes: checked.size,
    slotBytes: model.slotKiB * 1024,
    headroomPct: Number(
      (((model.slotKiB * 1024 - checked.size) / (model.slotKiB * 1024)) * 100).toFixed(1),
    ),
    device: probe,
  };
  console.log(JSON.stringify(plan, null, 2));
}

async function captureTelemetry(port: string, seconds: number, outFile?: string) {
  sdk();
  const script = `
import serial, time, sys
ser = serial.Serial(sys.argv[1], 115200, timeout=0.5)
end = time.time() + float(sys.argv[2])
while time.time() < end:
    line = ser.readline().decode('utf-8', errors='replace')
    if line:
        sys.stdout.write(line)
        sys.stdout.flush()
ser.close()
`;
  const lines: string[] = [];
  await new Promise<void>((accept, reject) => {
    const child = spawn(python, ['-c', script, port, String(seconds)], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      process.stdout.write(text);
      lines.push(...text.split(/\r?\n/).filter((l) => l.length > 0));
    });
    child.once('error', reject);
    child.once('close', (code) =>
      code === 0 ? accept() : reject(new Error('Serial capture failed')),
    );
  });
  const caps = lines.find((l) => l.includes('caps={'));
  const metrics = lines.filter((l) => l.startsWith('haus metrics '));
  const summary = { port, seconds, capturedLines: lines.length, caps: caps ?? null, metrics };
  if (outFile) writeFileSync(outFile, JSON.stringify(summary, null, 2));
  console.log(JSON.stringify(summary, null, 2));
}

function generateReport(outPath: string, telemetryJson?: string) {
  const telemetry =
    telemetryJson && existsSync(telemetryJson)
      ? (JSON.parse(readFileSync(telemetryJson, 'utf8')) as {
          port?: string;
          caps?: string | null;
          metrics?: string[];
        })
      : null;
  const lines = [
    '# Haus Embedded HIL Validation Report',
    '',
    `Generated: ${new Date().toISOString()}`,
    '',
    '## Captured Telemetry',
    telemetry
      ? `- Port: \`${telemetry.port ?? 'unknown'}\`\n- Capabilities: \`${telemetry.caps ?? 'not observed'}\`\n- Metric samples: ${telemetry.metrics?.length ?? 0}`
      : '- Status: `HIL_REQUIRED` (no physical telemetry capture supplied)',
    '',
    '## Soak Test Gate Matrix (NEVER mark PASS before physical completion)',
    '| Duration | Criteria | Status |',
    '| --- | --- | --- |',
    '| 24 h | Zero heap drift, `degrade=0`, `hwm >= 1024 B`, Wi-Fi reconnect backoff | `HIL_REQUIRED` (`NOT_RUN`) |',
    '| 72 h | Repeated commissioning/unpairing, wear limiter, interrupted OTA recovery | `HIL_REQUIRED` (`NOT_RUN`) |',
    '| 168 h | Household load, 50/50 randomized power cuts, thermal & coexistence check | `HIL_REQUIRED` (`NOT_RUN`) |',
    '',
  ];
  writeFileSync(outPath, lines.join('\n'));
  console.log('Wrote HIL report:', outPath);
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  if (cmd === 'detect' && rest[0]) {
    console.log(JSON.stringify(probePort(rest[0]), null, 2));
  } else if (cmd === 'backup' && rest[0] && rest[1]) {
    safeBackup(rest[0], rest[1]);
  } else if (cmd === 'verify' && rest[0] && rest[1]) {
    verifyOrDryRun(rest[0], rest[1], false);
  } else if (cmd === 'dry-run' && rest[0] && rest[1]) {
    verifyOrDryRun(rest[0], rest[1], true);
  } else if (cmd === 'telemetry' && rest[0]) {
    const secs = rest[1] ? Number(rest[1]) : 15;
    await captureTelemetry(rest[0], Number.isFinite(secs) && secs > 0 ? secs : 15, rest[2]);
  } else if (cmd === 'report' && rest[0]) {
    generateReport(rest[0], rest[1]);
  } else {
    console.error(
      'Usage: hil.ts detect <port> | backup <port> <dir> | verify <target> <port> | dry-run <target> <port> | telemetry <port> [secs] [out.json] | report <out.md> [telemetry.json]',
    );
    process.exit(1);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
