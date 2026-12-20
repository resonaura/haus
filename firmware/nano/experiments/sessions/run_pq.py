# SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov.
"""Relink the WROOM Matter build into a disposable hybrid-PQ loopback experiment on esp-emu."""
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
with tempfile.TemporaryDirectory(prefix='haus-pq-loopback-') as directory:
    temp = Path(directory)
    source = program.read_text()
    ready = 'report_metrics("ready", (int)HAUS_MEM_STAGE_WIFI_UP);'
    if source.count(ready) != 1 or source.count('void app_main(void) {') != 1:
        raise ValueError('Review the probe insertion on this firmware version')
    (temp / 'main.c').write_text(source.replace(
        'void app_main(void) {', '#include "pq_probe.h"\nvoid app_main(void) {'
    ).replace(ready, ready + '\n    xTaskCreate(probe_pq_session, "pq-probe", 8192, NULL, 3, NULL);'))
    compile_cmd = command(' -c ' + str(program))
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
    run(convert[3:7] + ['merge_bin', '-o', str(flash), '--flash_mode', 'dio', '--flash_size', '4MB', *pairs])
    emu = subprocess.run([emulator, '--chip', 'esp32', '--firmware', flash, '--net', 'user', '--timeout', '60s'],
                         stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=75)
    output = emu.stdout.decode(errors='replace')
    for line in output.splitlines():
        if 'pqprobe ' in line or 'phase=ready' in line:
            print(line)
    if 'pqprobe step=pq_offer status=200 ' not in output or 'pqprobe step=pq_complete status=200 ' not in output:
        raise SystemExit('Emulated ESP32-WROOM-32 PQ handshake did not complete with HTTP 200')
    if 'complete_has_proof=1' not in output or 'complete_has_session=1' not in output or 'pq_active=0 ' not in output:
        raise SystemExit('Emulated PQ handshake missing sessionKeyProofHex or leaked PQ heap')
    if any('alloc_failed=0' not in line for line in output.splitlines() if 'pqprobe step=' in line):
        raise SystemExit('Internal allocator exhausted during emulated PQ handshake')
