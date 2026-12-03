/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { ClockDomainEstimator, type ClockEstimate, type ClockSyncSample } from '@haus/core/media';
import { AdaptiveHermiteResampler } from '../dsp/resampler.js';

/**
 * Closed-loop adaptive clock follower: ingests four-timestamp clock samples into `ClockDomainEstimator`
 * and continuously steers `AdaptiveHermiteResampler`'s fractional rate ratio (`driftPpm`) without clicks.
 */
export class AdaptiveClockFollower {
  readonly estimator = new ClockDomainEstimator(32);
  readonly resampler: AdaptiveHermiteResampler;
  private lastEstimate: ClockEstimate = {
    offsetUs: 0,
    rttUs: 0,
    minRttUs: 0,
    jitterUs: 0,
    asymmetricUncertaintyUs: 0,
    driftPpm: 0,
    sampleCount: 0,
    confidence: 0,
    epoch: 1,
  };

  reset(): number {
    const epoch = this.estimator.reset();
    this.lastEstimate = this.estimator.current();
    this.resampler.setRatio(this.inputRate, this.outputRate, 0);
    return epoch;
  }

  constructor(
    private readonly channels: number,
    private readonly inputRate: number,
    private readonly outputRate: number,
  ) {
    this.resampler = new AdaptiveHermiteResampler(channels, inputRate, outputRate);
  }

  ingestClockSample(sample: ClockSyncSample): ClockEstimate {
    this.lastEstimate = this.estimator.ingest(sample);
    this.resampler.setRatio(this.inputRate, this.outputRate, this.lastEstimate.driftPpm);
    return this.lastEstimate;
  }

  processDriftCompensated(input: Float32Array): Float32Array {
    const rateScale = this.outputRate / Math.max(1, this.inputRate);
    const maxOutFrames = Math.ceil((input.length / this.channels) * rateScale * 1.15) + 16;
    const out = new Float32Array(maxOutFrames * this.channels);
    const { outputFramesWritten } = this.resampler.process(input, out);
    return out.subarray(0, outputFramesWritten * this.channels);
  }

  currentEstimate(): ClockEstimate {
    return this.lastEstimate;
  }
}
