/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/** Compilers that run side by side, as many as this machine has cores. */

import { spawn } from 'node:child_process';
import { availableParallelism } from 'node:os';

let idle = availableParallelism();
const waiting: (() => void)[] = [];

/** Runs a compiler when a core is free, and shows what it said in one piece. */
export async function compile(compiler: string, args: readonly string[]): Promise<boolean> {
  if (idle > 0) idle -= 1;
  else await new Promise<void>((free) => waiting.push(free));
  try {
    return await new Promise<boolean>((done) => {
      const said: Buffer[] = [];
      const child = spawn(compiler, args, { stdio: ['ignore', 'pipe', 'pipe'] });
      child.stdout.on('data', (chunk: Buffer) => said.push(chunk));
      child.stderr.on('data', (chunk: Buffer) => said.push(chunk));
      child.on('error', (error) => {
        console.error(`${compiler}: ${error.message}`);
        done(false);
      });
      child.on('close', (status) => {
        if (said.length > 0) process.stderr.write(Buffer.concat(said));
        done(status === 0);
      });
    });
  } finally {
    const next = waiting.shift();
    if (next) next();
    else idle += 1;
  }
}
