/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/**
 * Runs the checks of the native desktop, each in a process of its own: `bun headless.ts [name…]`,
 * where a name is any part of a path below. `ALONE` measures time and needs FFmpeg and `build:audio`.
 *
 * `WAITING` fails through a fault of KazumiGX that `scripts/gpui/faults` reproduces. Such a check
 * still runs: it may fail with the message written here and no other, and once it passes, the run
 * asks for it to be moved to the others. One that does not always fail says in `when` it does,
 * and may pass.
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
  'gpui/checks/audio-3d.tsx',
  'gpui/checks/brand-icon-stability.tsx',
  'gpui/checks/brand-integrations-discovery.ts',
  'gpui/checks/camera/history.tsx',
  'gpui/checks/camera/live-recovery.tsx',
  'gpui/checks/camera/presentation.tsx',
  'gpui/checks/camera/preview.tsx',
  'gpui/checks/camera/reconnect.tsx',
  'gpui/checks/camera/select.tsx',
  'gpui/checks/camera/settings.tsx',
  'gpui/checks/camera/thumbnail.tsx',
  'gpui/checks/charts.tsx',
  'gpui/checks/config-flow-stability.tsx',
  'gpui/checks/feedback.tsx',
  'gpui/checks/light-control.tsx',
  'gpui/checks/modal-backdrop-occlusion.ts',
  'gpui/checks/native-leaves.tsx',
  'gpui/checks/onboarding-flow.tsx',
  'gpui/checks/remotes.tsx',
  'gpui/checks/select-layout.tsx',
  'gpui/checks/setup-and-repairs-flows.ts',
  'gpui/statistics.tsx',
];
const ALONE: readonly string[] = [
  'gpui/check-camera-modal.tsx',
  'gpui/checks/camera/audio.tsx',
  'gpui/verify.ts',
  'gpui/verify.ts --recover',
  'gpui/verify.ts --reopen',
];
const WAITING: Readonly<
  Record<string, { readonly fault: string; readonly says: string; readonly when?: string }>
> = {
  'gpui/check-canvas-and-xterm.ts': {
    fault: 'opengl',
    says: 'macOS CGLChoosePixelFormat failed (10002)',
    when: 'on a virtual Mac',
  },
  'gpui/checks/camera-playback.tsx': { fault: 'percent', says: 'Recording did not start.' },
  'gpui/checks/camera/width.ts': {
    fault: 'width',
    says: 'Expected the camera card to match the cards at 740px',
  },
  'gpui/checks/incremental-rendering.ts': {
    fault: 'scrollbar',
    says: 'Expected background HomeWorkspace replay on a caret move in the modal',
  },
  'gpui/checks/media-and-intercom.tsx': {
    fault: 'segments',
    says: 'Missing receiver-master-enable in GPUIX',
  },
  'gpui/checks/topbar-and-sticky-dock.ts': {
    fault: 'culled',
    says: 'Expected horizontal HomeCategoryDock to auto-scroll toward Servers pill',
    when: 'the machine is slow',
  },
  'gpui/checks/scroll-incremental.ts': {
    fault: 'scrollbar',
    says: 'Expected 1 draw per wheel step',
  },
};
const LANES = 3;
const LIMIT_MS = 120_000;

const desktop = fileURLToPath(new URL('../../', import.meta.url));
const wanted = process.argv.slice(2);
const chosen = (checks: readonly string[]) =>
  wanted.length ? checks.filter((check) => wanted.some((name) => check.includes(name))) : checks;
const failed: string[] = [];
const waiting: string[] = [];

function run(check: string): Promise<void> {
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
    }, LIMIT_MS);
    const end = (reason: string | undefined) => {
      clearTimeout(limit);
      const text = Buffer.concat(output).toString('utf8');
      const known = WAITING[check];
      const seconds = ((performance.now() - started) / 1000).toFixed(1);
      if (known && !late && reason && text.includes(known.says)) {
        waiting.push(check);
        console.log(
          `WAIT ${check} (${seconds} s): KazumiGX, scripts/gpui/faults/${known.fault}.ts`,
        );
      } else if (reason || (known && !known.when)) {
        failed.push(check);
        console.log(
          `FAIL ${check} (${seconds} s): ${reason ?? 'it passes now, take it off WAITING'}`,
        );
        console.log(text);
      } else console.log(`PASS ${check} (${seconds} s)`);
      done();
    };
    child.on('error', (error) => end(error.message));
    child.on('close', (code, signal) =>
      end(
        late ? `no end after ${LIMIT_MS / 1000} s` : code === 0 ? undefined : `${signal ?? code}`,
      ),
    );
  });
}

const queue = [...chosen([...TOGETHER, ...Object.keys(WAITING)])];
const alone = chosen(ALONE);
const count = queue.length + alone.length;
if (!count) throw new Error(`No check is called ${wanted.join(', ')}`);
await Promise.all(
  Array.from({ length: LANES }, async () => {
    for (let check = queue.shift(); check; check = queue.shift()) await run(check);
  }),
);
for (const check of alone) await run(check);
console.log(
  `${count - failed.length - waiting.length} of ${count} checks passed, ${waiting.length} wait for KazumiGX, ${failed.length} failed.`,
);
process.exit(failed.length ? 1 : 0);
