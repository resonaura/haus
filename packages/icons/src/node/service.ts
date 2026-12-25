/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { IconRenderService } from '@kgx/icons/node';
import { PillowDecoder } from './raster.js';
import { findHausIconWorker } from './worker.js';

export interface HausIconServiceOptions {
  readonly cacheRoot: string;
  readonly tileSize?: number;
  readonly concurrency?: number;
  readonly workerThreads?: number;
}

/** Draws and keeps brand icons: the engine of KazumiGX with the worker and the decoder of Haus. */
export class HausIconService extends IconRenderService {
  private readonly raster: PillowDecoder;

  constructor(options: HausIconServiceOptions) {
    const raster = new PillowDecoder();
    super({
      ...options,
      workerBinaryPath: findHausIconWorker() ?? undefined,
      decode: raster.decode,
    });
    this.raster = raster;
  }

  override async dispose(): Promise<void> {
    await super.dispose();
    this.raster.dispose();
  }
}
