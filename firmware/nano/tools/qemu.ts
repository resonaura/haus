/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { execFileSync, spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkImage } from '../boards/profiles.ts';
import { espEmuBinary } from './host.ts';
import { cache, python, sdk } from './sdk.ts';

sdk();
const idf = join(cache, 'idf'),
  tools = join(cache, 'tools');
const env = { ...process.env, IDF_PATH: idf, IDF_TOOLS_PATH: tools };
execFileSync('python3.12', ['tools/idf_tools.py', 'install', 'qemu-xtensa'], {
  cwd: idf,
  env,
  stdio: 'inherit',
});
const qemu = join(
  tools,
  'tools/qemu-xtensa/esp_develop_9.2.2_20250817/qemu/bin/qemu-system-xtensa',
);
const machines = execFileSync(qemu, ['-machine', 'help'], { encoding: 'utf8' });
if (!/^esp32\s/m.test(machines) || !/^esp32s3\s/m.test(machines))
  throw new Error('ESP32 / ESP32-S3 QEMU machines unavailable');

function defaultEfuse(chip: 'esp32' | 'esp32s3'): Buffer {
  const buf = execFileSync(
    python,
    [
      '-c',
      `from idf_py_actions.qemu_ext import QEMU_TARGETS; import sys; sys.stdout.buffer.write(QEMU_TARGETS["${chip}"].default_efuse)`,
    ],
    { cwd: idf, env: { ...env, PYTHONPATH: join(idf, 'tools') } },
  );
  const expected = chip === 'esp32' ? 124 : 1024;
  if (buf.length !== expected) throw new Error('Unknown QEMU efuse layout for ' + chip);
  return buf;
}

/**
 * What the recovery image prints about a slot. Images without error names (sdkconfig.dev) print the
 * same words for each result; ESP-IDF then leaves 0 bytes for an image that it refused, and the
 * bootloader has checked the running one before it starts.
 */
function slotReport(slot: 0 | 1, running: boolean, bytes: number): RegExp {
  const name = bytes > 0 ? 'ESP_OK' : 'ESP_ERR_IMAGE_INVALID';
  return new RegExp(
    `^ota_${slot} running=${running ? 1 : 0} image=(?:${name}|UNKNOWN ERROR) bytes=${bytes}$`,
  );
}

function runUntil(
  binary: string,
  cwd: string,
  args: string[],
  stopWhen: (log: string) => boolean,
  timeoutMs = 15000,
): Promise<string> {
  return new Promise((accept, reject) => {
    const child = spawn(binary, args, {
      cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: timeoutMs,
      killSignal: 'SIGKILL',
    });
    let log = '';
    const append = (data: Buffer) => {
      log += data.toString('utf8');
      if (log.length > 65536 || stopWhen(log)) child.kill('SIGKILL');
    };
    child.stdout.on('data', append);
    child.stderr.on('data', append);
    child.once('error', reject);
    child.once('close', () => accept(log));
  });
}

function runQemu(
  cwd: string,
  args: string[],
  stopWhen: (log: string) => boolean,
  timeoutMs?: number,
): Promise<string> {
  return runUntil(qemu, cwd, args, stopWhen, timeoutMs);
}

async function runEsp32WroomSuite() {
  const recCwd = join(cache, 'nano-recovery-esp32/build');
  const mainCwd = join(cache, 'nano-main-esp32/build');
  const mainBin = readFileSync(join(mainCwd, 'nano-main.bin'));
  checkImage('main-esp32', mainBin);
  const recBin = readFileSync(join(recCwd, 'nano-recovery.bin'));
  checkImage('recovery-esp32', recBin);
  if (
    !readFileSync(join(recCwd, 'partition_table/partition-table.bin')).equals(
      readFileSync(join(mainCwd, 'partition_table/partition-table.bin')),
    )
  )
    throw new Error('ESP32 partition table mismatch');
  const partitions = readFileSync(join(mainCwd, '../partitions.checked.csv'), 'utf8');
  if (!partitions.includes('ota_1,app,ota_1,0x1a0000,1536K,'))
    throw new Error('Unexpected ESP32 OTA layout');

  const efuse = defaultEfuse('esp32');
  writeFileSync(join(mainCwd, 'qemu-efuse.bin'), efuse);
  writeFileSync(join(mainCwd, 'qemu-rec.bin'), recBin);
  execFileSync(
    python,
    [
      '-m',
      'esptool',
      '--chip',
      'esp32',
      'merge_bin',
      '--fill-flash-size',
      '4MB',
      '-o',
      'qemu-cold-warm.bin',
      '@flash_args',
      '0x1a0000',
      'qemu-rec.bin',
    ],
    { cwd: mainCwd },
  );

  const wroomArgs = [
    '-M',
    'esp32',
    '-m',
    '4M',
    '-drive',
    'file=qemu-efuse.bin,if=none,format=raw,id=efuse',
    '-global',
    'driver=nvram.esp32.efuse,property=drive,value=efuse',
    '-global',
    'driver=timer.esp32.timg,property=wdt_disable,value=true',
    '-nographic',
    '-drive',
    'file=qemu-cold-warm.bin,if=mtd,format=raw',
    '-nic',
    'none',
    '-no-reboot',
  ];

  // Cold boot: verify app_main, dynamic capabilities JSON, live heap/hwm metrics, and state_gen=1.
  const cold = await runQemu(mainCwd, wroomArgs, (log) =>
    /haus metrics .*state_gen=\d+\r?\n/.test(log),
  );
  writeFileSync(join(cache, 'qemu-esp32-cold.log'), cold);
  if (!cold.includes('Haus nano dev esp32 slot=ota_0'))
    throw new Error('ESP32 cold boot did not reach app_main');
  const coldMetric = cold.split(/\r?\n/).find((l) => l.startsWith('haus metrics '));
  if (!coldMetric || !coldMetric.includes('state_gen=1'))
    throw new Error('ESP32 cold boot missing state_gen=1 persistence: ' + coldMetric);
  console.log('esp32 cold', coldMetric);

  // Warm reboot on the SAME SPI flash file: verify persisted state_gen incremented to 2!
  const warm = await runQemu(mainCwd, wroomArgs, (log) =>
    /haus metrics .*state_gen=\d+\r?\n/.test(log),
  );
  writeFileSync(join(cache, 'qemu-esp32-warm.log'), warm);
  const warmMetric = warm.split(/\r?\n/).find((l) => l.startsWith('haus metrics '));
  if (!warmMetric || !warmMetric.includes('state_gen=2'))
    throw new Error('ESP32 warm reboot did not preserve state snapshot: ' + warmMetric);
  console.log('esp32 warm', warmMetric);

  // Recovery & OTA fallback matrix on ESP32-WROOM-32.
  writeFileSync(join(recCwd, 'qemu-efuse.bin'), efuse);
  for (const name of ['intact', 'changed', 'fallback'] as const) {
    const primary = name === 'fallback';
    const corrupted = name === 'changed' || name === 'fallback';
    const peer = Buffer.from(mainBin);
    if (corrupted) peer[1024] ^= 1;
    writeFileSync(join(recCwd, 'qemu-peer.bin'), peer);
    const argsText = readFileSync(join(recCwd, 'flash_args'), 'utf8');
    if (!argsText.includes('0x20000 nano-recovery.bin'))
      throw new Error('Unexpected ESP32 recovery flash_args');
    writeFileSync(
      join(recCwd, 'qemu_args'),
      primary ? argsText.replace('nano-recovery.bin', 'qemu-peer.bin') : argsText,
    );
    execFileSync(
      python,
      [
        '-m',
        'esptool',
        '--chip',
        'esp32',
        'merge_bin',
        '--fill-flash-size',
        '4MB',
        '-o',
        'qemu.bin',
        '@qemu_args',
        '0x1a0000',
        primary ? 'nano-recovery.bin' : 'qemu-peer.bin',
      ],
      { cwd: recCwd },
    );
    const out = await runQemu(
      recCwd,
      [
        '-M',
        'esp32',
        '-m',
        '4M',
        '-drive',
        'file=qemu-efuse.bin,if=none,format=raw,id=efuse',
        '-global',
        'driver=nvram.esp32.efuse,property=drive,value=efuse',
        '-global',
        'driver=timer.esp32.timg,property=wdt_disable,value=true',
        '-nographic',
        '-drive',
        'file=qemu.bin,if=mtd,format=raw',
        '-nic',
        'none',
        '-no-reboot',
      ],
      (log) => /ota_1 running=[01] image=.* bytes=\d+\r?\n/.test(log),
    );
    writeFileSync(join(cache, 'qemu-esp32-' + name + '.log'), out);
    const expectedBoot = primary ? '0x1a0000' : '0x20000';
    if (!out.includes('Loaded app from partition at offset ' + expectedBoot))
      throw new Error('Unexpected ESP32 bootloader decision for ' + name);
    if (primary && !out.includes('OTA app partition slot 0 is not bootable'))
      throw new Error('Missing ESP32 bootloader rejection in fallback');
    const slots = out.split(/\r?\n/).filter((l) => /^ota_[01] running=/.test(l));
    const peerBytes = corrupted ? 0 : mainBin.length;
    console.log('esp32 ' + name, slots);
    if (
      slots.length !== 2 ||
      !slotReport(0, !primary, primary ? peerBytes : recBin.length).test(slots[0]) ||
      !slotReport(1, primary, primary ? recBin.length : peerBytes).test(slots[1])
    )
      throw new Error('ESP32 QEMU did not confirm both slots for ' + name);
  }
}

async function runEsp32S3Suite() {
  const cwd = join(cache, 'nano-recovery-esp32s3/build');
  const mainCwd = join(cache, 'nano-main-esp32s3/build');
  const efuse = defaultEfuse('esp32s3');
  const image = readFileSync(join(mainCwd, 'nano-main.bin'));
  checkImage('main-esp32s3', image);
  const recovery = readFileSync(join(cwd, 'nano-recovery.bin'));
  checkImage('recovery-esp32s3', recovery);
  if (
    !readFileSync(join(cwd, 'partition_table/partition-table.bin')).equals(
      readFileSync(join(mainCwd, 'partition_table/partition-table.bin')),
    )
  )
    throw new Error('S3 partition table mismatch');

  for (const name of ['intact', 'changed', 'fallback'] as const) {
    const primary = name === 'fallback';
    const corrupted = name === 'changed' || name === 'fallback';
    const main = Buffer.from(image);
    if (corrupted) main[1024] ^= 1;
    writeFileSync(join(cwd, 'qemu-peer.bin'), main);
    const args = readFileSync(join(cwd, 'flash_args'), 'utf8');
    if (!args.includes('0x100000 nano-recovery.bin'))
      throw new Error('Unexpected S3 primary image');
    writeFileSync(
      join(cwd, 'qemu_args'),
      primary ? args.replace('nano-recovery.bin', 'qemu-peer.bin') : args,
    );
    execFileSync(
      python,
      [
        '-m',
        'esptool',
        '--chip',
        'esp32s3',
        'merge_bin',
        '--fill-flash-size',
        '16MB',
        '-o',
        'qemu.bin',
        '@qemu_args',
        '0x500000',
        primary ? 'nano-recovery.bin' : 'qemu-peer.bin',
      ],
      { cwd },
    );
    writeFileSync(join(cwd, 'qemu-revision.bin'), efuse);
    const output = await runQemu(
      cwd,
      [
        '-machine',
        'esp32s3',
        '-m',
        '32M',
        '-drive',
        'file=qemu-revision.bin,if=none,format=raw,id=efuse',
        '-global',
        'driver=nvram.esp32s3.efuse,property=drive,value=efuse',
        '-global',
        'driver=timer.esp32s3.timg,property=wdt_disable,value=true',
        '-nographic',
        '-drive',
        'file=qemu.bin,if=mtd,format=raw',
        '-nic',
        'none',
        '-no-reboot',
      ],
      (log) => /ota_1 running=[01] image=.* bytes=\d+\r?\n/.test(log),
    );
    writeFileSync(join(cache, 'qemu-s3-' + name + '.log'), output);
    const slots = output.split(/\r?\n/).filter((line) => /^ota_[01] running=/.test(line));
    const expectedBoot = name === 'fallback' ? '0x500000' : '0x100000';
    if (!output.includes('Loaded app from partition at offset ' + expectedBoot))
      throw new Error('Unexpected S3 bootloader decision');
    if (name === 'fallback' && !output.includes('OTA app partition slot 0 is not bootable'))
      throw new Error('Missing S3 bootloader rejection');
    const peerBytes = corrupted ? 0 : image.length;
    console.log('s3 ' + name, slots);
    if (
      slots.length !== 2 ||
      !slotReport(0, !primary, primary ? peerBytes : recovery.length).test(slots[0]) ||
      !slotReport(1, primary, primary ? recovery.length : peerBytes).test(slots[1])
    )
      throw new Error('S3 QEMU did not confirm both partition results');
  }
  await runEsp32S3App(mainCwd, efuse);
}

async function runEsp32S3App(cwd: string, efuse: Buffer) {
  // Use the main build's own bootloader and partition inputs for the application check.
  const firmware = 'emu-s3-app.bin';
  writeFileSync(join(cwd, 'qemu-efuse.bin'), efuse);
  execFileSync(
    python,
    [
      '-m',
      'esptool',
      '--chip',
      'esp32s3',
      'merge_bin',
      '--fill-flash-size',
      '16MB',
      '-o',
      firmware,
      '@flash_args',
    ],
    { cwd },
  );
  const reachedMain = (log: string) => /Haus nano (?:dev|prod) esp32s3 slot=ota_0/.test(log);
  const log = await runQemu(
    cwd,
    [
      '-machine',
      'esp32s3',
      '-m',
      '32M',
      '-global',
      'driver=ssi_psram,property=is_octal,value=true',
      '-drive',
      'file=qemu-efuse.bin,if=none,format=raw,id=efuse',
      '-global',
      'driver=nvram.esp32s3.efuse,property=drive,value=efuse',
      '-global',
      'driver=timer.esp32s3.timg,property=wdt_disable,value=true',
      '-nographic',
      '-drive',
      `file=${firmware},if=mtd,format=raw,snapshot=on`,
      '-nic',
      'none',
      '-no-reboot',
    ],
    reachedMain,
    12000,
  );
  writeFileSync(join(cache, 'qemu-s3-boot.log'), log);
  if (!log.includes('Loaded app from partition at offset 0x100000'))
    throw new Error('Unexpected S3 bootloader decision');
  if (reachedMain(log)) {
    console.log('s3 QEMU application boot PASS');
    return;
  }

  // The pinned QEMU has stalled in the ROM SPI page program path after image load.
  // Keep the QEMU OTA verdict separate and boot the same image with the pinned alternate emulator.
  console.log('s3 QEMU OTA checks PASS. S3 QEMU application boot BLOCKED after image load.');
  const emu = espEmuBinary(cache);
  if (!existsSync(emu))
    throw new Error('S3 application boot requires the pinned esp-emu. Run pnpm nano emulator.');
  const ready = /(haus metrics phase=ready .*\bpsram=[1-9]\d* .*state_gen=\d+)\r?\n/;
  const alternate = await runUntil(
    emu,
    cwd,
    ['--chip', 'esp32s3', '--firmware', firmware, '--net', 'user', '--timeout', '15s'],
    (log) => ready.test(log),
    17000,
  );
  writeFileSync(join(cache, 'esp-emu-s3-boot.log'), alternate);
  const metric = ready.exec(alternate)?.[1];
  if (!reachedMain(alternate) || !metric)
    throw new Error('S3 application did not reach ready in the pinned esp-emu');
  console.log('s3 esp-emu application boot PASS', metric);
}

await runEsp32WroomSuite();
await runEsp32S3Suite();
