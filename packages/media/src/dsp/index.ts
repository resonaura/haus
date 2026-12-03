/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import type { DspNodeConfig } from '@haus/core/media';
import { BiquadFilter, computeBiquadCoefficients, LinkwitzRileyCrossover } from './biquad.js';
import {
  BrickwallLimiter,
  DirectFirConvolver,
  LoudnessNormalizer,
  MultiChannelDelayLine,
  SmoothGainRamper,
} from './dynamics.js';

export * from './biquad.js';
export * from './dynamics.js';
export * from './resampler.js';

/**
 * Composable real-time DSP chain executing outside UI threads.
 * When `bitPerfectBypass: true` is active, samples pass through untouched with 0 bit modifications.
 */
export class DspProcessorChain {
  private config: DspNodeConfig;
  private readonly eqFilters = new Map<string, BiquadFilter>();
  private readonly delayLine: MultiChannelDelayLine;
  private readonly gainRamper: SmoothGainRamper;
  private readonly limiter: BrickwallLimiter;
  private loudness?: LoudnessNormalizer;
  private crossover?: LinkwitzRileyCrossover;
  private convolver?: DirectFirConvolver;
  private readonly subScratch: Float32Array;

  constructor(
    private readonly channels: number,
    private readonly sampleRate: number,
    initialConfig: DspNodeConfig,
    impulseLibrary?: ReadonlyMap<string, Float32Array>,
  ) {
    this.config = initialConfig;
    this.delayLine = new MultiChannelDelayLine(channels, sampleRate);
    this.delayLine.setDelayMs(initialConfig.delayMs, true);
    this.gainRamper = new SmoothGainRamper(sampleRate, initialConfig.gainDb, initialConfig.balance);
    this.gainRamper.setParameters(
      initialConfig.gainDb,
      initialConfig.balance,
      Boolean(initialConfig.phaseInvert),
      true,
    );
    this.limiter = new BrickwallLimiter(sampleRate, initialConfig.limiterCeilingDb ?? -0.3);
    this.subScratch = new Float32Array(4096);
    this.syncModules(initialConfig, impulseLibrary, true);
  }

  updateConfig(next: DspNodeConfig, impulseLibrary?: ReadonlyMap<string, Float32Array>): void {
    this.config = next;
    this.delayLine.setDelayMs(next.delayMs, false);
    this.gainRamper.setParameters(next.gainDb, next.balance, Boolean(next.phaseInvert), false);
    if (next.limiterCeilingDb !== undefined) {
      this.limiter.setCeilingDb(next.limiterCeilingDb);
    }
    this.syncModules(next, impulseLibrary, false);
  }

  private syncModules(
    cfg: DspNodeConfig,
    impulseLibrary?: ReadonlyMap<string, Float32Array>,
    instant = false,
  ): void {
    for (const band of cfg.eqBands) {
      if (!band.enabled) continue;
      const coeffs = computeBiquadCoefficients(band, this.sampleRate);
      const existing = this.eqFilters.get(band.id);
      if (existing) {
        existing.setTarget(coeffs, instant);
      } else {
        this.eqFilters.set(band.id, new BiquadFilter(this.channels, coeffs));
      }
    }

    if (cfg.loudnessNormalizeTargetLufs !== undefined) {
      if (!this.loudness) {
        this.loudness = new LoudnessNormalizer(
          this.channels,
          this.sampleRate,
          cfg.loudnessNormalizeTargetLufs,
        );
      } else {
        this.loudness.setTargetLufs(cfg.loudnessNormalizeTargetLufs);
      }
    }

    if (cfg.crossover?.enabled) {
      if (!this.crossover) {
        this.crossover = new LinkwitzRileyCrossover(
          this.channels,
          cfg.crossover.frequencyHz,
          this.sampleRate,
        );
      } else {
        this.crossover.update(cfg.crossover.frequencyHz, this.sampleRate);
      }
    }

    if (cfg.convolutionImpulseId && impulseLibrary?.has(cfg.convolutionImpulseId)) {
      this.convolver = new DirectFirConvolver(
        this.channels,
        impulseLibrary.get(cfg.convolutionImpulseId)!,
      );
    } else if (!cfg.convolutionImpulseId) {
      this.convolver = undefined;
    }
  }

  get isBitPerfectBypass(): boolean {
    return Boolean(this.config.bitPerfectBypass);
  }

  processInterleaved(buffer: Float32Array): void {
    if (this.config.bitPerfectBypass) {
      return; // Bit-exact passthrough
    }

    for (const band of this.config.eqBands) {
      if (!band.enabled) continue;
      this.eqFilters.get(band.id)?.processInterleaved(buffer, this.channels);
    }

    if (this.convolver) {
      this.convolver.processInterleaved(buffer);
    }

    if (this.config.crossover?.enabled && this.crossover) {
      const frames = Math.min(Math.floor(buffer.length / this.channels), this.subScratch.length);
      const subOut = this.subScratch.subarray(0, frames);
      this.crossover.split(buffer, subOut);
      if (this.config.crossover.routeSubwooferRole === 'LFE') {
        // Subwoofer sink receives only the phase-coherent low-passed sum
        for (let f = 0; f < frames; f++) {
          for (let c = 0; c < this.channels; c++) {
            buffer[f * this.channels + c] = subOut[f]!;
          }
        }
      }
    }

    if (this.config.loudnessNormalizeTargetLufs !== undefined && this.loudness) {
      this.loudness.processInterleaved(buffer);
    }

    this.gainRamper.processInterleaved(buffer, this.channels);
    this.delayLine.processInterleaved(buffer);

    if (this.config.limiterCeilingDb !== undefined) {
      this.limiter.processInterleaved(buffer, this.channels);
    }
  }
}
