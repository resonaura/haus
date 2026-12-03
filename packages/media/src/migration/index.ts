/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { createHash } from 'node:crypto';

export interface MigrationShellCommandResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

/**
 * Injected execution port for local or SSH host commands.
 * Credentials are passed exclusively via runtime transport configuration—never logged, serialized, or persisted.
 */
export interface MigrationHostExecutor {
  readonly targetLabel: string;
  exec(command: string): Promise<MigrationShellCommandResult>;
}

export interface DetectedLegacyAudioService {
  readonly name: string;
  readonly manager: 'systemd' | 'openrc' | 'runit' | 'docker' | 'process';
  readonly active: boolean;
  readonly enabled: boolean;
  readonly kind:
    'shairport-sync' | 'nqptp' | 'snapclient' | 'snapserver' | 'owntone' | 'custom-sync';
  readonly configPath?: string;
  readonly reverseDependents: readonly string[];
}

export interface ParsedShairportConfig {
  readonly receiverName?: string;
  readonly outputBackend?: string;
  readonly alsaOutputDevice?: string;
  readonly port?: number;
  readonly airplayDeviceId?: string;
}

export interface LegacyAudioHostReport {
  readonly inspectedAtIso: string;
  readonly targetLabel: string;
  readonly hostname: string;
  readonly machineId: string;
  readonly services: readonly DetectedLegacyAudioService[];
  readonly shairportConfig?: ParsedShairportConfig;
  readonly conflictingPortsInUse: readonly number[];
  readonly alsaLockedDevices: readonly string[];
  readonly safeToCutover: boolean;
  readonly appleHomeRePairingRequired: boolean;
  readonly blockers: readonly string[];
}

export interface LegacyMigrationBackupManifest {
  readonly backupId: string;
  readonly createdAtIso: string;
  readonly hostname: string;
  readonly machineId: string;
  readonly backupDirectory: string;
  readonly backedUpFiles: ReadonlyArray<{ readonly originalPath: string; readonly sha256: string }>;
  readonly previouslyActiveUnits: readonly string[];
  readonly previouslyEnabledUnits: readonly string[];
}

export interface LegacyMigrationCutoverResult {
  readonly status: 'completed' | 'aborted' | 'rolled-back';
  readonly backup: LegacyMigrationBackupManifest;
  readonly stoppedServices: readonly string[];
  readonly migratedReceiverName?: string;
  readonly migratedAlsaDevice?: string;
  readonly appleHomeRePairingRequired: boolean;
  readonly verificationPassed: boolean;
  readonly notes: readonly string[];
}

const SAFE_UNIT_NAME_RE = /^[a-zA-Z0-9_.@:-]{1,128}$/;

function assertSafeUnitName(name: string): string {
  if (!SAFE_UNIT_NAME_RE.test(name)) {
    throw new Error(`unsafe_service_unit_name:${name.slice(0, 32)}`);
  }
  return name;
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

export function resolveMigrationTargetFromEnv(env: NodeJS.ProcessEnv = process.env): {
  readonly host?: string;
  readonly user?: string;
} {
  const host = env.HAUS_MIGRATION_HOST?.trim();
  const user = env.HAUS_MIGRATION_USER?.trim();
  return {
    ...(host ? { host } : {}),
    ...(user ? { user } : {}),
  };
}

export function parseShairportSyncConfig(rawText: string): ParsedShairportConfig {
  const stripComments = rawText
    .split(/\r?\n/)
    .map((line) => line.replace(/\/\/.*$/, '').replace(/#.*$/, ''))
    .join('\n');

  const extractBlock = (section: string): string => {
    const re = new RegExp(`\\b${section}\\s*=\\s*\\{([\\s\\S]*?)\\};`, 'i');
    return re.exec(stripComments)?.[1] ?? '';
  };
  const extractStr = (block: string, key: string): string | undefined => {
    const re = new RegExp(`\\b${key}\\s*=\\s*"([^"]+)"`, 'i');
    return re.exec(block)?.[1]?.trim();
  };
  const extractNum = (block: string, key: string): number | undefined => {
    const re = new RegExp(`\\b${key}\\s*=\\s*(\\d+)`, 'i');
    const m = re.exec(block)?.[1];
    return m ? Number.parseInt(m, 10) : undefined;
  };

  const general = extractBlock('general');
  const alsa = extractBlock('alsa');

  return {
    receiverName: extractStr(general, 'name'),
    outputBackend: extractStr(general, 'output_backend'),
    port: extractNum(general, 'port'),
    alsaOutputDevice: extractStr(alsa, 'output_device'),
  };
}

const KNOWN_UNITS: ReadonlyArray<{
  readonly unit: string;
  readonly kind: DetectedLegacyAudioService['kind'];
  readonly configPath?: string;
}> = [
  { unit: 'shairport-sync', kind: 'shairport-sync', configPath: '/etc/shairport-sync.conf' },
  { unit: 'nqptp', kind: 'nqptp' },
  { unit: 'snapclient', kind: 'snapclient', configPath: '/etc/default/snapclient' },
  { unit: 'snapserver', kind: 'snapserver', configPath: '/etc/snapserver.conf' },
  { unit: 'owntone', kind: 'owntone', configPath: '/etc/owntone.conf' },
];

/**
 * Inspects a Linux hub or remote host cleanly without modifying state or hardcoding deployment hosts.
 */
export async function inspectLegacyAudioHost(
  executor: MigrationHostExecutor,
): Promise<LegacyAudioHostReport> {
  const hostRes = await executor.exec('hostname 2>/dev/null || uname -n');
  const idRes = await executor.exec('cat /etc/machine-id 2>/dev/null || echo unknown-machine');
  const hostname = hostRes.stdout.trim() || 'unknown-host';
  const machineId = idRes.stdout.trim() || 'unknown-machine';

  const services: DetectedLegacyAudioService[] = [];
  const blockers: string[] = [];

  for (const candidate of KNOWN_UNITS) {
    const activeRes = await executor.exec(
      `systemctl is-active ${candidate.unit} 2>/dev/null || true`,
    );
    const enabledRes = await executor.exec(
      `systemctl is-enabled ${candidate.unit} 2>/dev/null || true`,
    );
    const activeState = activeRes.stdout.trim();
    const enabledState = enabledRes.stdout.trim();

    if (activeState === 'active' || enabledState === 'enabled') {
      const rdepsRes = await executor.exec(
        `systemctl list-dependencies --reverse --plain ${candidate.unit}.service 2>/dev/null || true`,
      );
      const reverseDependents = rdepsRes.stdout
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(
          (l) =>
            l.endsWith('.service') &&
            l !== `${candidate.unit}.service` &&
            !KNOWN_UNITS.some((k) => `${k.unit}.service` === l),
        );

      services.push({
        name: candidate.unit,
        manager: 'systemd',
        active: activeState === 'active',
        enabled: enabledState === 'enabled',
        kind: candidate.kind,
        ...(candidate.configPath ? { configPath: candidate.configPath } : {}),
        reverseDependents,
      });
    }
  }

  // Also detect custom systemd audio sync services or Docker containers
  const customUnitsRes = await executor.exec(
    "systemctl list-units --type=service --all --no-legend 2>/dev/null | awk '{print $1}' | grep -Ei 'audio-sync|airplay|raop|rtp-sync' || true",
  );
  for (const line of customUnitsRes.stdout
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean)) {
    const baseName = line.replace(/\.service$/, '');
    if (SAFE_UNIT_NAME_RE.test(baseName) && !services.some((s) => s.name === baseName)) {
      const act = await executor.exec(
        `systemctl is-active ${shellQuote(baseName)} 2>/dev/null || true`,
      );
      services.push({
        name: baseName,
        manager: 'systemd',
        active: act.stdout.trim() === 'active',
        enabled: true,
        kind: 'custom-sync',
        reverseDependents: [],
      });
    }
  }

  // Also detect OpenRC and runit audio-sync services cleanly
  for (const candidate of KNOWN_UNITS) {
    if (services.some((s) => s.name === candidate.unit)) continue;
    const rcRes = await executor.exec(
      `rc-service ${shellQuote(candidate.unit)} status 2>/dev/null || true`,
    );
    if (/started/i.test(rcRes.stdout)) {
      services.push({
        name: candidate.unit,
        manager: 'openrc',
        active: true,
        enabled: true,
        kind: candidate.kind,
        ...(candidate.configPath ? { configPath: candidate.configPath } : {}),
        reverseDependents: [],
      });
      continue;
    }
    const svRes = await executor.exec(
      `sv status ${shellQuote(candidate.unit)} 2>/dev/null || true`,
    );
    if (/^run:/i.test(svRes.stdout.trim())) {
      services.push({
        name: candidate.unit,
        manager: 'runit',
        active: true,
        enabled: true,
        kind: candidate.kind,
        ...(candidate.configPath ? { configPath: candidate.configPath } : {}),
        reverseDependents: [],
      });
    }
  }

  const dockerRes = await executor.exec(
    "docker ps --format '{{.Names}} {{.Image}}' 2>/dev/null | grep -Ei 'shairport|nqptp|snapcast|airconnect' || true",
  );
  for (const line of dockerRes.stdout
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean)) {
    const containerName = line.split(/\s+/)[0]!;
    if (!SAFE_UNIT_NAME_RE.test(containerName)) continue;
    services.push({
      name: containerName,
      manager: 'docker',
      active: true,
      enabled: true,
      kind: line.toLowerCase().includes('shairport') ? 'shairport-sync' : 'custom-sync',
      reverseDependents: [],
    });
  }

  let shairportConfig: ParsedShairportConfig | undefined;
  const confRes = await executor.exec(
    'cat /etc/shairport-sync.conf /usr/local/etc/shairport-sync.conf 2>/dev/null || true',
  );
  if (confRes.stdout.trim()) {
    shairportConfig = parseShairportSyncConfig(confRes.stdout);
  }

  const portsRes = await executor.exec(
    "ss -tulnp 2>/dev/null | awk '{print $5, $7}' || ss -tuln 2>/dev/null | awk '{print $5}' || netstat -tuln 2>/dev/null | awk '{print $4}' || true",
  );
  const watchedPorts = [319, 320, 5000, 7000];
  const conflictingPortsInUse = watchedPorts.filter((p) =>
    new RegExp(`:${p}\\b`).test(portsRes.stdout),
  );
  for (const line of portsRes.stdout.split(/\r?\n/)) {
    if (/:319\b|:320\b/.test(line) && /users:\(\("/i.test(line)) {
      const match = /users:\(\("([^"]+)"/i.exec(line);
      const ownerProc = match?.[1];
      if (ownerProc && ownerProc !== 'nqptp' && !ownerProc.includes('haus')) {
        blockers.push(`PTP port 319/320 is held by unrelated process "${ownerProc}".`);
      }
    }
  }

  const alsaRes = await executor.exec(
    "grep -l 'state: RUNNING' /proc/asound/card*/pcm*/sub*/status 2>/dev/null || true",
  );
  const alsaLockedDevices = alsaRes.stdout
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);

  for (const svc of services) {
    if (svc.reverseDependents.length > 0) {
      blockers.push(
        `Service ${svc.name} has unrelated reverse dependents: ${svc.reverseDependents.join(', ')}`,
      );
    }
  }

  return {
    inspectedAtIso: new Date().toISOString(),
    targetLabel: executor.targetLabel,
    hostname,
    machineId,
    services,
    ...(shairportConfig ? { shairportConfig } : {}),
    conflictingPortsInUse,
    alsaLockedDevices,
    safeToCutover: blockers.length === 0,
    // Shairport Sync AirPlay 2 HomeKit pairings bind to its internal key file; report honestly if re-pairing is needed.
    appleHomeRePairingRequired: services.some((s) => s.kind === 'shairport-sync'),
    blockers,
  };
}

/**
 * Performs a backed-up, health-verified cutover from legacy Shairport/NQPTP/audio-sync services
 * to Haus Receiver, automatically rolling back if verification fails.
 */
export async function executeControlledAudioMigration(input: {
  readonly executor: MigrationHostExecutor;
  readonly expectedMachineId?: string;
  readonly backupRootDir?: string;
  readonly verifyHausReplacement: () => Promise<boolean>;
}): Promise<LegacyMigrationCutoverResult> {
  const report = await inspectLegacyAudioHost(input.executor);
  if (input.expectedMachineId && report.machineId !== input.expectedMachineId) {
    throw new Error(`host_identity_mismatch:${report.machineId}`);
  }
  if (!report.safeToCutover) {
    throw new Error(`unsafe_migration_blocked:${report.blockers.join('; ')}`);
  }

  const backupId = `haus-audio-migration-${Date.now()}`;
  const backupDir = `${input.backupRootDir ?? '/var/backups/haus-audio'}/${backupId}`;
  await input.executor.exec(
    `mkdir -p ${shellQuote(backupDir)} && chmod 700 ${shellQuote(backupDir)}`,
  );

  const backedUpFiles: Array<{ readonly originalPath: string; readonly sha256: string }> = [];
  for (const svc of report.services) {
    if (!svc.configPath) continue;
    const readRes = await input.executor.exec(
      `cat ${shellQuote(svc.configPath)} 2>/dev/null || true`,
    );
    if (readRes.stdout.length > 0) {
      const digest = createHash('sha256').update(readRes.stdout, 'utf8').digest('hex');
      const flatName = svc.configPath.replaceAll('/', '_');
      await input.executor.exec(
        `cp -p ${shellQuote(svc.configPath)} ${shellQuote(`${backupDir}/${flatName}`)}`,
      );
      backedUpFiles.push({ originalPath: svc.configPath, sha256: digest });
    }
  }

  const backup: LegacyMigrationBackupManifest = {
    backupId,
    createdAtIso: new Date().toISOString(),
    hostname: report.hostname,
    machineId: report.machineId,
    backupDirectory: backupDir,
    backedUpFiles,
    previouslyActiveUnits: report.services.filter((s) => s.active).map((s) => s.name),
    previouslyEnabledUnits: report.services.filter((s) => s.enabled).map((s) => s.name),
  };

  const stopped: string[] = [];
  for (const svc of report.services) {
    const safeName = assertSafeUnitName(svc.name);
    if (svc.manager === 'systemd') {
      await input.executor.exec(
        `systemctl stop ${shellQuote(safeName)} && systemctl disable ${shellQuote(safeName)}`,
      );
      stopped.push(safeName);
    } else if (svc.manager === 'openrc') {
      await input.executor.exec(
        `rc-service ${shellQuote(safeName)} stop && rc-update del ${shellQuote(safeName)} default 2>/dev/null || true`,
      );
      stopped.push(safeName);
    } else if (svc.manager === 'runit') {
      await input.executor.exec(`sv down ${shellQuote(safeName)}`);
      stopped.push(safeName);
    } else if (svc.manager === 'docker') {
      await input.executor.exec(
        `docker stop ${shellQuote(safeName)} && docker update --restart=no ${shellQuote(safeName)}`,
      );
      stopped.push(safeName);
    }
  }

  const verified = await input.verifyHausReplacement().catch(() => false);
  if (!verified) {
    await rollbackAudioMigration(input.executor, backup);
    return {
      status: 'rolled-back',
      backup,
      stoppedServices: [],
      appleHomeRePairingRequired: report.appleHomeRePairingRequired,
      verificationPassed: false,
      notes: [
        'Replacement Haus receiver verification failed; legacy services automatically restored.',
      ],
    };
  }

  return {
    status: 'completed',
    backup,
    stoppedServices: stopped,
    ...(report.shairportConfig?.receiverName
      ? { migratedReceiverName: report.shairportConfig.receiverName }
      : {}),
    ...(report.shairportConfig?.alsaOutputDevice
      ? { migratedAlsaDevice: report.shairportConfig.alsaOutputDevice }
      : {}),
    appleHomeRePairingRequired: report.appleHomeRePairingRequired,
    verificationPassed: true,
    notes: [
      `Stopped and disabled superseded units (${stopped.join(', ') || 'none'}) without deleting shared system packages.`,
      ...(report.appleHomeRePairingRequired
        ? [
            'If previously added to Apple Home via Shairport Sync, re-pair the Haus AirPlay 2 accessory once in Apple Home.',
          ]
        : []),
    ],
  };
}

export async function rollbackAudioMigration(
  executor: MigrationHostExecutor,
  manifest: LegacyMigrationBackupManifest,
): Promise<void> {
  for (const file of manifest.backedUpFiles) {
    const flatName = file.originalPath.replaceAll('/', '_');
    await executor.exec(
      `cp -p ${shellQuote(`${manifest.backupDirectory}/${flatName}`)} ${shellQuote(file.originalPath)}`,
    );
  }
  for (const unit of manifest.previouslyEnabledUnits) {
    const safeUnit = assertSafeUnitName(unit);
    await executor.exec(
      `systemctl enable ${shellQuote(safeUnit)} 2>/dev/null || rc-update add ${shellQuote(safeUnit)} default 2>/dev/null || docker update --restart=unless-stopped ${shellQuote(safeUnit)} 2>/dev/null || true`,
    );
  }
  for (const unit of manifest.previouslyActiveUnits) {
    const safeUnit = assertSafeUnitName(unit);
    await executor.exec(
      `systemctl start ${shellQuote(safeUnit)} 2>/dev/null || rc-service ${shellQuote(safeUnit)} start 2>/dev/null || sv up ${shellQuote(safeUnit)} 2>/dev/null || docker start ${shellQuote(safeUnit)} 2>/dev/null || true`,
    );
  }
}
