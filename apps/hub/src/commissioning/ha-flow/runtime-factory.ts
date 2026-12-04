/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { Logger } from '@nestjs/common';
import { HaFlowRuntime } from '@haus/kitsune';

export function createHaFlowRuntime(options: {
  readonly pythonBin?: string;
  readonly configDir: string;
  readonly depsDir: string;
  readonly frontendBase: string;
  readonly componentsOverlayDir?: string;
  readonly logger: Logger;
}): HaFlowRuntime {
  const runtime = new HaFlowRuntime({
    pythonBin: options.pythonBin,
    configDir: options.configDir,
    depsDir: options.depsDir,
    frontendBase: options.frontendBase,
    componentsOverlayDir: options.componentsOverlayDir,
    startupTimeoutMs: 120_000,
  });
  let tracebackLines = 0;
  runtime.onWorkerStderr((line) => {
    if (/\bTraceback\b/i.test(line)) tracebackLines = 16;
    const important =
      tracebackLines > 0 ||
      /\b(?:WARNING|ERROR|CRITICAL|Exception)\b|\b[A-Za-z0-9_.]+(?:Error|Exception|NotLoaded|NotFound|Failed):/i.test(
        line,
      );
    if (!important) return;
    if (tracebackLines > 0) tracebackLines -= 1;
    options.logger.warn(`[HAWorker] ${line.slice(0, 400)}`);
  });
  return runtime;
}
