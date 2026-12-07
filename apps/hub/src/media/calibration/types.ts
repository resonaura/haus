/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import type {
  CalibrationCaptureMode,
  CalibrationSessionSnapshot,
  CalibrationTargetSpeaker,
  ExtendedCalibrationProfile,
} from '@haus/core/media';
import type { GccPhatMeasurementResult } from '@haus/media';

export interface CalibrationSessionCallbacks {
  emitCalibrationChirp?(input: {
    readonly sessionId: string;
    readonly routeId?: string;
    readonly target: CalibrationTargetSpeaker;
    readonly chirpPcm: Float32Array;
    readonly sampleRate: number;
  }): Promise<void>;
  applyCompensation?(input: {
    readonly sessionId: string;
    readonly routeId?: string;
    readonly compensationByEndpointId: ReadonlyMap<string, number>;
  }): Promise<void>;
  saveCalibrationProfile?(profile: ExtendedCalibrationProfile): Promise<void>;
}

export interface InternalSession {
  snapshot: CalibrationSessionSnapshot;
  readonly bootstrapTokenHash: Buffer;
  participantTokenHash?: Buffer;
  claimed: boolean;
  readonly baselineCompensationByEndpoint: ReadonlyMap<string, number>;
  appliedCompensationByEndpoint?: ReadonlyMap<string, number>;
  preCalibrationSkewMs?: number;
  totalSubmittedMeasurements: number;
  readonly trialsByEndpoint: Map<string, GccPhatMeasurementResult[]>;
  readonly listeners: Set<(snap: CalibrationSessionSnapshot) => void>;
}

export interface CreateCalibrationSessionInput {
  readonly routeId?: string;
  readonly captureMode: CalibrationCaptureMode;
  readonly listeningPositionId?: string;
  readonly publicOrigin: string;
  readonly selfSignedTls?: boolean;
  readonly certificateDownloadUrl?: string;
  readonly targets: readonly Omit<CalibrationTargetSpeaker, 'status' | 'trialsCompleted'>[];
  readonly baselineCompensationByEndpoint?: ReadonlyMap<string, number>;
  readonly ttlMs?: number;
  readonly trialsPerSpeaker?: number;
}

export interface CreatedCalibrationSession {
  readonly snapshot: CalibrationSessionSnapshot;
  readonly scopedToken: string;
}

export interface ClaimedCalibrationSession {
  readonly participantToken: string;
  readonly snapshot: CalibrationSessionSnapshot;
}
