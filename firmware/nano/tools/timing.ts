/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/**
 * Machine-code check of the curve arithmetic that handles secrets in a Nano/Mini image
 * (libsodium's ref10, linked for HomeKit pairing). Constant-time C is not constant-time code
 * (§7.2): GCC turned fe25519_cswap's mask into branches on RISC-V until targets/sodium.cmake
 * stopped it, and it lowers every 64-bit add on Xtensa, which has no carry flag, to a branch.
 *
 * Each straight-line helper below must hold no conditional branch, except the Xtensa carry
 * idiom `bgeu lo, addend, 1f; addi hi, hi, ±1; 1:`, which is counted and reported as the open
 * finding it is (docs/history/2026-12-15-crypto-audit.md, C1). No branch is necessary, not
 * sufficient: instruction latencies, caches and the hardware accelerators are not checked here.
 *
 * Usage: node firmware/nano/tools/timing.ts <image.elf> <objdump>
 */

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';

/** Leaves on the secret path of X25519 and Ed25519 signing; the first group must be present. */
const required = [
  'fe25519_mul',
  'fe25519_sq',
  'fe25519_cswap',
  'fe25519_cmov',
  'ge25519_cmov8',
  'sc25519_muladd',
  'sc25519_reduce',
];
const optional = [
  'fe25519_sq2',
  'fe25519_add',
  'fe25519_sub',
  'fe25519_neg',
  'fe25519_reduce',
  'fe25519_tobytes',
  'ge25519_cmov',
  'ge25519_madd',
  'ge25519_p2_dbl',
  'ge25519_add',
  'ge25519_p1p1_to_p2',
  'ge25519_p1p1_to_p3',
  'ge25519_p3_to_cached',
];

type Arch = 'xtensa' | 'riscv';

const branches: Record<Arch, RegExp> = {
  xtensa:
    /^(beq|bne|blt|bge|bltu|bgeu|bany|bnone|ball|bnall|bbc|bbs|bbci|bbsi|beqz|bnez|bltz|bgez|beqi|bnei|blti|bgei|bltui|bgeui|beqz\.n|bnez\.n|bf|bt|loop|loopnez|loopgtz)$/,
  riscv:
    /^(beq|bne|blt|bge|bltu|bgeu|beqz|bnez|blez|bgez|bltz|bgtz|bgt|ble|bgtu|bleu|c\.beqz|c\.bnez)$/,
};

interface Instruction {
  readonly address: number;
  readonly op: string;
  readonly args: string;
}

/** The ELF's machine: Xtensa (94) or RISC-V (243). */
function arch(elf: string): Arch {
  const header = readFileSync(elf).subarray(0, 20);
  const machine = header.readUInt16LE(18);
  if (machine === 94) return 'xtensa';
  if (machine === 243) return 'riscv';
  throw new Error(`${elf}: unexpected ELF machine ${machine}`);
}

/** Every copy of each named function (static helpers are compiled once per unit). */
function functions(
  elf: string,
  objdump: string,
  names: readonly string[],
): Map<string, Instruction[][]> {
  const args = ['-d', '--no-show-raw-insn', elf];
  const text = execFileSync(objdump, args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  const wanted = new Set(names);
  const found = new Map<string, Instruction[][]>();
  let current: Instruction[] | undefined;
  for (const line of text.split('\n')) {
    const head = /^[0-9a-f]+ <([^>]+)>:$/.exec(line);
    if (head?.[1] !== undefined) {
      const name = head[1].replace(/[.$](part|isra|constprop|cold)[.$]\d+$/, '');
      current = wanted.has(name) ? [] : undefined;
      if (current !== undefined) found.set(name, [...(found.get(name) ?? []), current]);
      continue;
    }
    const insn = /^\s*([0-9a-f]+):\t(\S+)\s*(.*)$/.exec(line);
    if (insn?.[1] !== undefined && insn[2] !== undefined && current !== undefined) {
      current.push({ address: Number.parseInt(insn[1], 16), op: insn[2], args: insn[3] ?? '' });
    }
  }
  return found;
}

/**
 * `bgeu lo, addend, L; addi[.n] hi, hi, ±1; L:` — the carry of a 64-bit add (or the borrow of a
 * subtraction) on Xtensa, also with the high word spilled: load, add ±1, store. A branch that
 * skips anything else is no carry.
 */
function carry(code: readonly Instruction[], at: number): boolean {
  const branch = code[at];
  const target = /,\s*([0-9a-f]+)(\s|$)/.exec(branch?.args ?? '')?.[1];
  if (branch?.op !== 'bgeu' || target === undefined) return false;
  const end = code.findIndex((insn) => insn.address === Number.parseInt(target, 16));
  const skipped = code.slice(at + 1, end);
  if (end <= at + 1 || skipped.length > 3) return false;
  const increments = skipped.filter(
    (insn) =>
      (insn.op === 'addi' || insn.op === 'addi.n') && /^a\d+,\s*a\d+,\s*-?1$/.test(insn.args),
  );
  const moves = skipped.filter((insn) => /^(l32i|s32i)(\.n)?$/.test(insn.op));
  return increments.length === 1 && increments.length + moves.length === skipped.length;
}

function main(): void {
  const [elf, objdump] = process.argv.slice(2);
  if (elf === undefined || objdump === undefined) {
    throw new Error('usage: timing.ts <image.elf> <objdump>');
  }
  const machine = arch(elf);
  const code = functions(elf, objdump, [...required, ...optional]);
  const missing = required.filter((name) => !code.has(name));
  if (missing.length > 0) {
    throw new Error(`${basename(elf)}: secret-path functions not found (${missing.join(', ')})`);
  }
  const failures: string[] = [];
  let carries = 0;
  let copies = 0;
  for (const [name, bodies] of code) {
    for (const body of bodies) {
      copies += 1;
      body.forEach((insn, at) => {
        if (!branches[machine].test(insn.op)) return;
        if (machine === 'xtensa' && carry(body, at)) {
          carries += 1;
          return;
        }
        failures.push(
          `${name}+0x${(insn.address - (body[0]?.address ?? 0)).toString(16)}: ${insn.op} ${insn.args}`,
        );
      });
    }
  }
  if (failures.length > 0) {
    throw new Error(
      `${basename(elf)}: conditional branches on the secret path:\n  ${failures.join('\n  ')}`,
    );
  }
  const residue =
    carries > 0
      ? `, except ${carries} carry and borrow branches GCC emits for 64-bit arithmetic on Xtensa (open finding C1)`
      : '';
  console.log(
    `timing: ${copies} secret-path functions in ${basename(elf)} hold no conditional branch${residue}`,
  );
}

main();
