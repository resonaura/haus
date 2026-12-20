/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { execFileSync, spawn } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { espEmuBinary } from './host.ts';
import { cache, python, sdk } from './sdk.ts';

const espEmu = espEmuBinary(cache);

function mergeFlash(buildDir: string, chip: string, outName = 'esp-emu-flash.bin'): string {
  const argsJson = JSON.parse(readFileSync(join(buildDir, 'flasher_args.json'), 'utf8')) as {
    flash_files: Record<string, string>;
  };
  const pairs: string[] = [];
  for (const [offset, rel] of Object.entries(argsJson.flash_files)) {
    pairs.push(offset, join(buildDir, rel));
  }
  const out = join(buildDir, outName);
  execFileSync(
    python,
    [
      '-m',
      'esptool',
      '--chip',
      chip,
      'merge_bin',
      '-o',
      out,
      '--flash_mode',
      'dio',
      '--flash_size',
      chip === 'esp32' ? '4MB' : chip === 'esp32p4' ? '32MB' : chip === 'esp32s3' ? '16MB' : '4MB',
      ...pairs,
    ],
    { cwd: buildDir, stdio: 'pipe' },
  );
  return out;
}

function runEmu(
  chip: string,
  firmwarePath: string,
  extraArgs: string[],
  stopWhen: (log: string) => boolean,
  timeoutMs = 15_000,
): Promise<{ readonly log: string; readonly durationMs: number }> {
  const start = Date.now();
  return new Promise((resolve) => {
    const child = spawn(
      espEmu,
      [
        '--chip',
        chip,
        '--firmware',
        firmwarePath,
        '--timeout',
        `${Math.ceil(timeoutMs / 1000)}s`,
        ...extraArgs,
      ],
      {
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: timeoutMs + 2_000,
        killSignal: 'SIGKILL',
      },
    );
    let log = '';
    const onChunk = (buf: Buffer) => {
      log += buf.toString('utf8');
      if (log.length > 131072 || stopWhen(log)) child.kill('SIGKILL');
    };
    child.stdout.on('data', onChunk);
    child.stderr.on('data', onChunk);
    child.once('close', () => resolve({ log, durationMs: Date.now() - start }));
  });
}

async function runHostedPair(
  hostChip: string,
  hostFlash: string,
  slaveChip: string,
  slaveFlash: string,
  sockPath: string,
  stopToken: string,
): Promise<{ readonly log: string; readonly durationMs: number }> {
  rmSync(sockPath, { force: true });
  const start = Date.now();
  const slave = spawn(
    espEmu,
    [
      '--chip',
      slaveChip,
      '--firmware',
      slaveFlash,
      '--hosted',
      `bridge:slave:${sockPath}`,
      '--timeout',
      '20s',
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );
  await new Promise((r) => setTimeout(r, 400));

  try {
    const res = await runEmu(
      hostChip,
      hostFlash,
      ['--hosted', `bridge:host:${sockPath}`, '--hosted-reset-gpio', '54'],
      (l) => l.includes(stopToken),
      20_000,
    );
    return { log: res.log, durationMs: Date.now() - start };
  } finally {
    slave.kill('SIGKILL');
    rmSync(sockPath, { force: true });
  }
}

async function main(): Promise<void> {
  sdk();
  if (!existsSync(espEmu)) {
    throw new Error(`esp-emu v1.5.0 not found at ${espEmu}; run pnpm nano emulator`);
  }

  if (process.argv.includes('--wroom-matter')) {
    const target =
      'nano-main-esp32-matter' + (process.argv.includes('--prod-diag') ? '-prod-diag' : '');
    const flash = mergeFlash(join(cache, target, 'build'), 'esp32');
    const { log } = await runEmu('esp32', flash, ['--net', 'user'], (s) =>
      /phase=ready[^\n]+state_gen=\d+/.test(s),
    );
    const ready = log.split('\n').find((line) => line.includes('phase=ready'));
    if (!ready || !ready.includes('psram=0') || !log.includes('Haus nano')) {
      throw new Error('WROOM Matter image did not reach ready without PSRAM');
    }
    console.log(
      target,
      /Haus nano (dev|prod) [^\s]+/.exec(log)?.[0],
      /nvs_enc=\d/.exec(log)?.[0],
      ready,
    );
    return;
  }

  const results: Array<Record<string, unknown>> = [];

  // 1. WROOM 4MB Dual-OTA main
  {
    const bdir = join(cache, 'nano-main-esp32/build');
    const flash = mergeFlash(bdir, 'esp32');
    const res = await runEmu('esp32', flash, ['--net', 'user'], (l) => l.includes('phase=ready'));
    results.push({
      target: 'nano-main-esp32',
      emulator: 'esp-emu v1.5.0',
      passed: res.log.includes('phase=ready') && res.log.includes('Haus nano'),
      durationMs: res.durationMs,
      excerpt: res.log.split('\n').find((line) => line.includes('phase=ready')) ?? '',
    });
  }

  // 2. WROOM 4MB Combined (Matter Controller + Commissioner + HAP + 12 LAN + Automation + Kitsune + Wi-Fi + Scheduler)
  {
    const bdir = join(cache, 'experiments/matter-esp32-0m-onnet/build');
    if (existsSync(join(bdir, 'flasher_args.json'))) {
      const flash = mergeFlash(bdir, 'esp32');
      const res = await runEmu('esp32', flash, ['--net', 'user'], (l) =>
        l.includes('stage=post_controller_init'),
      );
      results.push({
        target: 'esp32-0m-combined',
        emulator: 'esp-emu v1.5.0',
        passed:
          res.log.includes('matter_ctrl=ESP_OK') &&
          res.log.includes('hap_crypto=PASS') &&
          res.log.includes('stage=post_controller_init'),
        durationMs: res.durationMs,
        excerpt:
          res.log.split('\n').find((line) => line.includes('stage=post_controller_init')) ?? '',
      });
    }
  }

  // 3. ESP32-S3 16MB Dual-OTA + 8MB Octal PSRAM (previously blocked in legacy QEMU)
  {
    const bdir = join(cache, 'nano-main-esp32s3/build');
    const flash = mergeFlash(bdir, 'esp32s3');
    const res = await runEmu('esp32s3', flash, ['--net', 'user'], (l) => l.includes('phase=ready'));
    results.push({
      target: 'nano-main-esp32s3 (8MB Octal PSRAM)',
      emulator: 'esp-emu v1.5.0',
      passed: res.log.includes('phase=ready') && res.log.includes('psram=8'),
      durationMs: res.durationMs,
      excerpt: res.log.split('\n').find((line) => line.includes('phase=ready')) ?? '',
    });
  }

  // 4. ESP32-S3 8MB Combined Matter + HAP + 12 LAN Drivers
  {
    const bdir = join(cache, 'experiments/matter-esp32s3-8m-ble/build');
    if (existsSync(join(bdir, 'flasher_args.json'))) {
      const flash = mergeFlash(bdir, 'esp32s3');
      const res = await runEmu('esp32s3', flash, ['--net', 'user'], (l) =>
        l.includes('stage=post_controller_init'),
      );
      results.push({
        target: 'esp32s3-8m-combined',
        emulator: 'esp-emu v1.5.0',
        passed:
          res.log.includes('matter_ctrl=ESP_OK') && res.log.includes('stage=post_controller_init'),
        durationMs: res.durationMs,
        excerpt:
          res.log.split('\n').find((line) => line.includes('stage=post_controller_init')) ?? '',
      });
    }
  }

  // 5. Mini P4 HOST + C5 SLAVE over virtual SDIO (--hosted bridge --hosted-reset-gpio 54)
  {
    const p4Dir = join(cache, 'nano-main-esp32p4/build');
    const c5Dir = join(cache, 'nano-net-esp32c5/build');
    if (
      existsSync(join(p4Dir, 'flasher_args.json')) &&
      existsSync(join(c5Dir, 'flasher_args.json'))
    ) {
      const p4Flash = mergeFlash(p4Dir, 'esp32p4');
      const c5Flash = mergeFlash(c5Dir, 'esp32c5');
      const res = await runHostedPair(
        'esp32p4',
        p4Flash,
        'esp32c5',
        c5Flash,
        '/tmp/haus-p4-c5-sdio.sock',
        'phase=ready',
      );
      results.push({
        target: 'mini-p4+c5 (SDIO hosted bridge)',
        emulator: 'esp-emu v1.5.0',
        passed: res.log.includes('Haus mini dev esp32p4') && res.log.includes('psram=16'),
        durationMs: res.durationMs,
        excerpt: res.log.split('\n').find((line) => line.includes('phase=ready')) ?? '',
      });
    }
  }

  // 6. Mini P4 + C6 variant (--hosted bridge)
  {
    const p4C6Dir = join(cache, 'nano-main-c6-esp32p4/build');
    const c6Dir = join(cache, 'nano-net-esp32c6/build');
    if (
      existsSync(join(p4C6Dir, 'flasher_args.json')) &&
      existsSync(join(c6Dir, 'flasher_args.json'))
    ) {
      const p4Flash = mergeFlash(p4C6Dir, 'esp32p4');
      const c6Flash = mergeFlash(c6Dir, 'esp32c6');
      const res = await runHostedPair(
        'esp32p4',
        p4Flash,
        'esp32c6',
        c6Flash,
        '/tmp/haus-p4-c6-sdio.sock',
        'phase=ready',
      );
      results.push({
        target: 'mini-p4+c6 (SDIO hosted bridge)',
        emulator: 'esp-emu v1.5.0',
        passed: res.log.includes('Haus mini dev esp32p4'),
        durationMs: res.durationMs,
        excerpt: res.log.split('\n').find((line) => line.includes('phase=ready')) ?? '',
      });
    }
  }

  // 7. Thread RCP ESP32-H2 (silently switches UART0 into binary OpenThread Spinel HDLC 0x7e frames on app_main)
  {
    const h2Dir = join(cache, 'nano-rcp-esp32h2/build');
    if (existsSync(join(h2Dir, 'flasher_args.json'))) {
      const h2Flash = mergeFlash(h2Dir, 'esp32h2');
      const res = await runEmu(
        'esp32h2',
        h2Flash,
        [],
        (l) => l.includes('Calling app_main()') || /~[^~]{2,}~/.test(l),
        6_000,
      );
      const hasSpinelFrame = /~[^~]{2,}~/.test(res.log);
      results.push({
        target: 'rcp-esp32h2',
        emulator: 'esp-emu v1.5.0',
        passed:
          res.log.includes('ESP-ROM:esp32h2') &&
          (hasSpinelFrame || res.log.includes('Calling app_main()')),
        durationMs: res.durationMs,
        excerpt: hasSpinelFrame
          ? 'ESP-ROM:esp32h2 booted -> emitted Spinel HDLC reset frame (~...~)'
          : (res.log.split('\n').find((line) => line.includes('entry 0x')) ?? ''),
      });
    }
  }

  const outJson = join(cache, 'emu-matrix-report.json');
  writeFileSync(
    outJson,
    JSON.stringify({ generatedAt: new Date().toISOString(), results }, null, 2),
  );
  for (const row of results) {
    console.log(`MCU_EMULATION_VERIFIED=${JSON.stringify(row)}`);
    if (!row.passed) {
      throw new Error(`Emulation failed for ${String(row.target)}`);
    }
  }
}

void main();
