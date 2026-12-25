/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { execFileSync, spawnSync } from 'node:child_process';
import { closeSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { checkImage, inspectOutput, profile, target } from '../boards/profiles.ts';
import { installEspEmu } from './host.ts';
import { cache, git, python, root, sdk, sha } from './sdk.ts';

function inspect(port: string) {
  if (!/^\/dev\/(cu\.[\w.-]+|tty(?:USB|ACM)\d+)$/.test(port))
    throw new Error('Select one local serial port explicitly');
  const responses = ['flash_id', 'get_security_info'].map((operation) => {
    const result = spawnSync(
      python,
      [
        '-m',
        'esptool',
        '--port',
        port,
        '--before',
        'no_reset',
        '--after',
        'no_reset',
        '--no-stub',
        operation,
      ],
      { timeout: 15000, encoding: 'utf8' },
    );
    if (result.error) throw result.error;
    if (result.status !== 0) {
      console.warn(operation + ' unavailable');
      return '';
    }
    return result.stdout;
  });
  return inspectOutput(responses.join('\n'));
}

/** The end of a build log. Compiler commands run to several thousand characters, so lines are cut. */
function logTail(log: string, lines = 80, width = 400): string {
  return readFileSync(log, 'utf8')
    .trimEnd()
    .split('\n')
    .slice(-lines)
    .map((line) => (line.length > width ? line.slice(0, width) + ' …' : line))
    .join('\n');
}

function build(name: string, lock: ReturnType<typeof sdk>) {
  const model = target(name);
  const log = resolve(cache, name + '.log');
  const fd = openSync(log, 'w');
  try {
    console.log('Building', name, log);
    const args = [name.slice(0, name.lastIndexOf('-')), model.chip];
    execFileSync('bash', ['firmware/nano/tools/build.sh', ...args], {
      cwd: root,
      stdio: ['ignore', fd, fd],
    });
  } catch (error) {
    console.error(`${name} did not build; the end of ${log}:\n${logTail(log)}`);
    throw error;
  } finally {
    closeSync(fd);
  }
  const out = resolve(cache, 'nano-' + name);
  const read = (file: string) => readFileSync(resolve(out, file));
  const config = read('sdkconfig').toString();
  function requireSetting(key: string, value: string | number = 'y') {
    if (!config.split('\n').includes('CONFIG_' + key + '=' + value))
      throw new Error('Configuration drift ' + key);
  }
  const prefix = model.role === 'net' ? 'EH_TRANSPORT_CP_SDIO' : 'ESP_HOSTED_HOST_SDIO';
  if (model.role !== 'recovery')
    model.sdio.forEach((pin, i) =>
      requireSetting(prefix + '_PIN_' + ['CMD', 'CLK', 'D0', 'D1', 'D2', 'D3'][i], pin),
    );
  if (model.role === 'net') {
    for (const key of [
      'EH_TRANSPORT_CP_SDIO',
      'EH_TRANSPORT_CP_SDIO_MODE_STREAM',
      'ESP_HOSTED_CP_RPC_V2',
      'ESP_HOSTED_CP_FEAT_BT_HCI_VHCI',
      'ESP_HOSTED_CP_FEAT_PEER_DATA',
      'ESP_HOSTED_CP_FEAT_WIFI',
    ])
      requireSetting(key);
    if (/^CONFIG_ESP_HOSTED_CP_FEAT_(CLI|GPIO_EXP)=y/m.test(config))
      throw new Error('Unexpected remote controls');
  }
  if (model.role === 'rcp') {
    requireSetting('OPENTHREAD_RADIO');
    requireSetting('OPENTHREAD_RCP_UART');
  }
  if (model.role === 'main') {
    if (model.psram > 0) requireSetting('SPIRAM');
    else if (/^CONFIG_SPIRAM=y/m.test(config))
      throw new Error('Unexpected SPIRAM on no-PSRAM chip');
    requireSetting('LIBC_NEWLIB_NANO_FORMAT');
    requireSetting('MBEDTLS_DYNAMIC_BUFFER');
    requireSetting('HEAP_POISONING_LIGHT');
    requireSetting('FREERTOS_CHECK_STACKOVERFLOW_CANARY');
    if (model.chip === 'esp32p4') {
      requireSetting('ESP_HOSTED_HOST_RESET_GPIO', 54);
      requireSetting('ESP_HOSTED_CP_TARGET_ESP32' + (name.includes('-c6-') ? 'C6' : 'C5'));
      requireSetting('ESP_HOSTED_HOST_FEAT_PEER_DATA');
      requireSetting('ESP_WIFI_REMOTE_LIBRARY_HOSTED');
    }
  }
  const stem = 'build/nano-' + model.role;
  const bin = read(stem + '.bin');
  const files = [
    stem + '.bin',
    stem + '.map',
    stem + '.elf',
    'build/bootloader/bootloader.bin',
    'build/partition_table/partition-table.bin',
    'build/ota_data_initial.bin',
    'build/flash_args',
    'partitions.checked.csv',
    'sdkconfig',
    'size.txt',
  ];
  const report = {
    name,
    ...checkImage(name, bin),
    lock,
    commit: git('rev-parse', 'HEAD'),
    dirty: Boolean(git('status', '--porcelain')),
    files: Object.fromEntries(files.map((f) => [f, sha(read(f))])),
  };
  writeFileSync(resolve(out, 'build.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(name, report.size, report.files[stem + '.bin']);
  return report;
}

async function main([command, ...args]: string[]) {
  switch (command) {
    case 'bootstrap':
      if (!args.length) return void sdk(true);
      break;
    case 'emulator':
      if (!args.length) return void console.log(await installEspEmu(cache));
      break;
    case 'check':
      if (!args.length) return void console.log(sdk());
      break;
    case 'ports':
      if (!args.length)
        return void execFileSync(python, ['-m', 'serial.tools.list_ports', '-v'], {
          stdio: 'inherit',
        });
      break;
    case 'inspect':
      if (args.length === 1) return void console.log(inspect(args[0]));
      break;
    case 'build':
      if (args.length === 1) {
        target(args[0]);
        build(args[0], sdk());
        return;
      }
      break;
    case 'bundle':
      if (args.length === 1) {
        const board = profile(args[0]);
        const lock = sdk();
        const images = board.images.map((name) => build(name, lock));
        writeFileSync(
          resolve(cache, board.board + '.json'),
          JSON.stringify({ ...board, images }, null, 2) + '\n',
        );
        return;
      }
      break;
    case 'flash':
      if (args.length === 3 && args[0] === '--dry-run') {
        const model = target(args[1]);
        const out = resolve(cache, 'nano-' + model.name);
        const bin = readFileSync(resolve(out, 'build/nano-' + model.role + '.bin'));
        const device = inspect(args[2]);
        console.log({
          device,
          image: checkImage(model.name, bin, device),
          sha256: sha(bin),
          physicalWrite: false,
        });
        console.log(
          'HIL_REQUIRED. Check board wiring, partition map, identity backup and image trust. No writes available.',
        );
        console.log(readFileSync(resolve(out, 'build/flash_args'), 'utf8'));
        return;
      }
      break;
  }
  throw new Error(
    'Usage: pnpm nano bootstrap | emulator | check | ports | inspect <port> | build <role-chip> | bundle <board> | flash --dry-run <role-chip> <port>',
  );
}
try {
  await main(process.argv.slice(2));
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Nano command failed');
  process.exitCode = 1;
}
