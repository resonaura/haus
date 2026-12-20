# SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov.
"""Relink the existing WROOM Matter build into a disposable loopback experiment."""
import json
from pathlib import Path
import shlex
import shutil
import subprocess
import tempfile

here = Path(__file__).resolve().parent
cache = here.parents[3] / '.cache/nano'
build = cache / 'nano-main-esp32-matter/build'
program = build.parent / 'main/main.c'
emulator, = (cache / 'tools/esp-emu').glob('esp-emu-1.5.0-*/esp-emu')


def command(needle):
    line, = [line for line in commands if needle in line]
    return shlex.split(line)


def run(args):
    subprocess.run(args, cwd=build, check=True, stdout=subprocess.DEVNULL)


commands = subprocess.check_output(['ninja', '-t', 'commands'], cwd=build, text=True).splitlines()
with tempfile.TemporaryDirectory(prefix='haus-loopback-') as directory:
    temp = Path(directory)
    source = program.read_text()
    ready = 'report_metrics("ready", (int)HAUS_MEM_STAGE_WIFI_UP);'
    if source.count(ready) != 1 or source.count('void app_main(void) {') != 1:
        raise ValueError('Review the probe insertion on this firmware version')
    (temp / 'main.c').write_text(source.replace(
        'void app_main(void) {', '#include "loopback.h"\nvoid app_main(void) {'
    ).replace(ready, ready + '\n    xTaskCreate(probe_loopback, "loopback", 8192, NULL, 3, NULL);'))
    compile_cmd = command(' -c ' + str(program))
    # Drop the original dependency, object and source output paths.
    run(compile_cmd[:compile_cmd.index('-MD')] +
        ['-I', str(program.parent), '-I', str(here), '-o', str(temp / 'main.c.obj'), '-c', str(temp / 'main.c')])
    archive = 'esp-idf/main/libmain.a'
    shutil.copyfile(build / archive, temp / 'probe.a')
    archiver = compile_cmd[0].removesuffix('gcc') + 'ar'
    run([archiver, 'r', str(temp / 'probe.a'), str(temp / 'main.c.obj')])
    link = command(' -o nano-main.elf ')
    if link[:2] != [':', '&&'] or link[-2:] != ['&&', ':'] or archive not in link:
        raise ValueError('Unexpected ESP-IDF link command')
    replacements = {
        archive: str(temp / 'probe.a'),
        'nano-main.elf': str(temp / 'probe.elf'),
        '-Wl,--Map=' + str(build / 'nano-main.map'): '-Wl,--Map=' + str(temp / 'probe.map'),
    }
    run([replacements.get(arg, arg) for arg in link[2:-2]])
    convert = command(' elf2image ')
    run(convert[3:convert.index('-o')] + ['-o', str(temp / 'probe.bin'), str(temp / 'probe.elf')])
    flash = temp / 'flash.bin'
    files = json.loads((build / 'flasher_args.json').read_text())['flash_files']
    pairs = []
    for offset, name in files.items():
        pairs.extend([offset, str(temp / 'probe.bin') if name == 'nano-main.bin' else name])
    if str(temp / 'probe.bin') not in pairs:
        raise ValueError('Probe application missing')
    run(convert[3:7] + ['merge_bin', '-o', str(flash), '--flash_mode', 'dio', '--flash_size', '4MB', *pairs])
    emu = subprocess.run([emulator, '--chip', 'esp32', '--firmware', flash, '--net', 'user', '--timeout', '75s'],
                         stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=90)
    output = emu.stdout.decode(errors='replace')
    for line in output.splitlines():
        if 'probe step=' in line or 'phase=ready' in line:
            print(line)
    required = ('step=claim count=0 status=1', 'step=done count=0 status=0',
                'step=unauthorized count=1 status=401')
    if any(item not in output for item in required):
        raise SystemExit('Incomplete loopback identity or authorization test')
    # Require the whole observed three-client envelope. Failure to make a
    # fourth connection is diagnostic, never a required result.
    for index in range(1, 4):
        if (output.count(f'step=snapshot count={index} status=200 ') < (1 if index == 1 else 2)
                or f'step=live count={index} status=101 ' not in output
                or output.count(f'step=event count={index} status=1 ') < 4 - index):
            raise SystemExit('Incomplete loopback snapshot, reconnect or live delivery')
    if any('alloc_failed=0' not in line for line in output.splitlines() if 'probe step=' in line):
        raise SystemExit('Internal allocator exhausted during loopback')
