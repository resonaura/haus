/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { expect, it } from 'vitest';
import {
  generateHybridIdentity,
  HybridPqPairingInitiator,
  respondToHybridOffer,
} from '../../src/auth/pq-pairing.js';

// Reference exchange only. No network, persistent identity, or embedded crypto provider.
it('measures the complete signed pairing envelopes on the host', () => {
  const hub = generateHybridIdentity();
  const client = generateHybridIdentity();
  const samples: number[][] = [[], [], [], []];
  const size = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
  let lengths: number[] = [];
  for (let batch = 0; batch < 25; batch++) {
    const pending = Array.from({ length: 4 }, () => {
      const start = performance.now();
      const initiator = new HybridPqPairingInitiator(
        'reference-hub',
        'home',
        hub,
        Date.now() + 60000,
      );
      const offer = initiator.offer();
      samples[0].push(performance.now() - start);
      return { initiator, offer };
    });
    for (const { initiator, offer } of pending) {
      const start = performance.now();
      const peer = respondToHybridOffer(offer, 'reference-client', client);
      const response = performance.now();
      const result = initiator.complete(peer.response);
      const complete = performance.now();
      const valid = peer.verifyHubConfirm(result.hubEd25519SigB64, result.hubMldsaSigB64);
      const verify = performance.now();
      samples[1].push(response - start);
      samples[2].push(complete - response);
      samples[3].push(verify - complete);
      expect(valid && result.sessionKey.equals(peer.sessionKey)).toBe(true);
      lengths = [
        size(offer),
        size(peer.response),
        size({ hubEd25519SigB64: result.hubEd25519SigB64, hubMldsaSigB64: result.hubMldsaSigB64 }),
      ];
      result.sessionKey.fill(0);
      peer.sessionKey.fill(0);
    }
  }
  const timings = samples.map((values) => {
    values.sort((a, b) => a - b);
    return [49, 94, 98].map((index) => Number(values[index].toFixed(3)));
  });
  process.stdout.write('PQ host ' + JSON.stringify({ lengths, timings }) + '\n');
});
