/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import type { MediaNetworkTrustPolicy, MediaProtocolId } from '@haus/core/media';
import {
  AirPlay2HapSenderClient,
  AirPlayRtspSenderClient,
  type AirPlayHapPairingCredentials,
} from '@haus/media';

export interface AirPlayClientAdapter {
  sendAudioFrame(samples: Float32Array): void;
  setVolumePct(volumePct: number): Promise<void>;
  getReportedAudioLatencyMs?(): number | undefined;
  close(): Promise<void>;
}

/** Opens an authenticated/open AirPlay 2 (HAP/RTSP) or legacy RAOP sender session with port-7000 probe fallback. */
export async function openAirPlayClientWithFallback(input: {
  readonly protocol: MediaProtocolId;
  readonly host: string;
  readonly port: number;
  readonly sampleRate: number;
  readonly trustPolicy: MediaNetworkTrustPolicy;
  readonly isLoopback: boolean;
  readonly pairingCredentials?: AirPlayHapPairingCredentials;
}): Promise<AirPlayClientAdapter> {
  const connectHapAp2 = async (targetPort = input.port) => {
    const ap2 = new AirPlay2HapSenderClient(
      input.host,
      targetPort,
      input.sampleRate,
      input.trustPolicy,
      input.pairingCredentials,
    );
    try {
      await ap2.connectAndStartRecord();
      return ap2;
    } catch (err) {
      await ap2.close().catch(() => undefined);
      throw err;
    }
  };

  const connectLegacyRaop = async (encryptedSession = false) => {
    const raop = new AirPlayRtspSenderClient(input.host, input.port, input.trustPolicy);
    try {
      await raop.connectAndStartRecord(encryptedSession ? { encryptedSession: true } : undefined);
      return raop;
    } catch (err) {
      await raop.close().catch(() => undefined);
      throw err;
    }
  };

  const formatRejection = (err: unknown): Error => {
    const msg = err instanceof Error ? err.message : String(err);
    if (
      msg.includes('airplay_pairing_required') ||
      msg.includes('pair_m2_http_470') ||
      msg.includes('pair_m2_http_403') ||
      msg.includes('pair_m4_http_470') ||
      msg.includes('verify_m2_http_470') ||
      msg.includes('verify_m4_http_470') ||
      msg.includes('rejected_470') ||
      msg.includes('rejected_403')
    ) {
      return new Error(
        `airplay_pairing_required:${input.host}:${input.port}: Apple TV or AirPlay speaker requires on-screen PIN pairing (${msg})`,
      );
    }
    if (msg.includes('pair_m')) {
      return new Error(
        `airplay_setup_rejected_403:${input.host}:${input.port}: AirPlay speaker rejected unauthenticated setup (${msg})`,
      );
    }
    return err instanceof Error ? err : new Error(msg);
  };

  if (!input.isLoopback && (input.protocol === 'airplay2' || input.port === 7000)) {
    try {
      return await connectHapAp2(input.port);
    } catch (ap2Err) {
      const msg = ap2Err instanceof Error ? ap2Err.message : String(ap2Err);
      if (msg.includes('http_404') || msg.includes('http_405') || msg.includes('http_501')) {
        return connectLegacyRaop(false).catch((e) => {
          throw formatRejection(e);
        });
      }
      throw formatRejection(ap2Err);
    }
  }

  try {
    return await connectLegacyRaop(false);
  } catch (legacyErr) {
    const msg = legacyErr instanceof Error ? legacyErr.message : String(legacyErr);
    if (
      !input.isLoopback &&
      (msg.includes('rejected_403') || msg.includes('rejected_400') || msg.includes('rejected_470'))
    ) {
      try {
        return await connectHapAp2(input.port);
      } catch (ap2SamePortErr) {
        if (input.port !== 7000) {
          return connectHapAp2(7000).catch(() => {
            throw formatRejection(ap2SamePortErr);
          });
        }
        throw formatRejection(ap2SamePortErr);
      }
    }
    throw formatRejection(legacyErr);
  }
}
