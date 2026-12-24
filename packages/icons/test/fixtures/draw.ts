/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

// Draws icons at the same time, one after another, and ends without disposing of the worker.
import { NativeIconWorkerPool } from '@haus/icons/node';

const pool = new NativeIconWorkerPool({ binaryPath: process.argv[2] });
const draw = () => pool.renderAllBase(new Uint8Array(256 * 256 * 4).fill(200), 256, 256);
await draw();
const drawn = await Promise.all(Array.from({ length: 12 }, draw));
console.log(drawn[0]?.engine, drawn.length);
