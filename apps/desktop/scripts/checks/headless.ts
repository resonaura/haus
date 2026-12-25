/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/**
 * Runs the checks of the native desktop, each in a process of its own: `bun headless.ts [name…]`,
 * where a name is any part of a path below. `ALONE` measures time, needs FFmpeg and `build:audio`,
 * or draws in 3D, which keeps every core of a virtual Mac busy, for that has no graphics card.
 */
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const TOGETHER: readonly string[] = [
  'check-gpui.ts',
  'check-pairing.ts',
  'gpui/check-apps.ts',
  'gpui/check-automations.ts',
  'gpui/check-community.ts',
  'gpui/check-compositor.ts',
  'gpui/check-home-scroll.tsx',
  'gpui/check-integrations-import.ts',
  'gpui/check-masking-and-scroll-shadow.ts',
  'gpui/check-scenes.ts',
  'gpui/check-scroll.ts',
  'gpui/check-servers.ts',
  'gpui/checks/appletv.tsx',
  'gpui/checks/brand-icon-stability.tsx',
  'gpui/checks/brand-integrations-discovery.ts',
  'gpui/checks/camera-playback.tsx',
  'gpui/checks/camera/history.tsx',
  'gpui/checks/camera/live-recovery.tsx',
  'gpui/checks/camera/presentation.tsx',
  'gpui/checks/camera/preview.tsx',
  'gpui/checks/camera/reconnect.tsx',
  'gpui/checks/camera/select.tsx',
  'gpui/checks/camera/settings.tsx',
  'gpui/checks/camera/thumbnail.tsx',
  'gpui/checks/camera/width.ts',
  'gpui/checks/charts.tsx',
  'gpui/checks/config-flow-stability.tsx',
  'gpui/checks/feedback.tsx',
  'gpui/checks/incremental-rendering.ts',
  'gpui/checks/light-control.tsx',
  'gpui/checks/media-and-intercom.tsx',
  'gpui/checks/modal-backdrop-occlusion.ts',
  'gpui/checks/native-leaves.tsx',
  'gpui/checks/onboarding-flow.tsx',
  'gpui/checks/remotes.tsx',
  'gpui/checks/scroll-incremental.ts',
  'gpui/checks/select-layout.tsx',
  'gpui/checks/setup-and-repairs-flows.ts',
  'gpui/checks/topbar-and-sticky-dock.ts',
  'gpui/statistics.tsx',
];
const ALONE: readonly string[] = [
  'gpui/check-canvas-and-xterm.ts',
  'gpui/checks/audio-3d.tsx',
  'gpui/check-camera-modal.tsx',
  'gpui/checks/camera/audio.tsx',
  'gpui/verify.ts',
  'gpui/verify.ts --recover',
  'gpui/verify.ts --reopen',
];
const LANES = 3;
const LIMIT_MS = 120_000;
const ALONE_LIMIT_MS = 300_000;

const desktop = fileURLToPath(new URL('../../', import.meta.url));
const wanted = process.argv.slice(2);
const chosen = (checks: readonly string[]) =>
  wanted.length ? checks.filter((check) => wanted.some((name) => check.includes(name))) : checks;
const failed: string[] = [];

function run(check: string, limitMs: number): Promise<void> {
  const started = performance.now();
  return new Promise((done) => {
    const child = spawn(
      process.execPath,
      [
        '--preload',
        './scripts/checks/engine.ts',
        '--conditions=development',
        ...`scripts/${check}`.split(' '),
      ],
      { cwd: desktop, env: { ...process.env, GPUIX_BACKGROUND: '1' } },
    );
    const output: Buffer[] = [];
    child.stdout.on('data', (chunk: Buffer) => output.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => output.push(chunk));
    let late = false;
    const limit = setTimeout(() => {
      late = true;
      child.kill('SIGKILL');
    }, limitMs);
    const end = (reason: string | undefined) => {
      clearTimeout(limit);
      const text = Buffer.concat(output).toString('utf8');
      const seconds = ((performance.now() - started) / 1000).toFixed(1);
      if (reason) {
        failed.push(check);
        console.log(`FAIL ${check} (${seconds} s): ${reason}`);
        console.log(text);
      } else console.log(`PASS ${check} (${seconds} s)`);
      done();
    };
    child.on('error', (error) => end(error.message));
    child.on('close', (code, signal) =>
      end(late ? `no end after ${limitMs / 1000} s` : code === 0 ? undefined : `${signal ?? code}`),
    );
  });
}

const queue = [...chosen(TOGETHER)];
const alone = chosen(ALONE);
const count = queue.length + alone.length;
if (!count) throw new Error(`No check is called ${wanted.join(', ')}`);
await Promise.all(
  Array.from({ length: LANES }, async () => {
    for (let check = queue.shift(); check; check = queue.shift()) await run(check, LIMIT_MS);
  }),
);
for (const check of alone) await run(check, ALONE_LIMIT_MS);
console.log(`${count - failed.length} of ${count} checks passed.`);
process.exit(failed.length ? 1 : 0);
