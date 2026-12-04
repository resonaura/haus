/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import type { CalibrationSessionSnapshot, CalibrationSessionStage } from '@haus/core/media';
import type { InternalSession } from './types.js';
export function isTerminal(stage: CalibrationSessionStage): boolean {
  return stage === 'completed' || stage === 'cancelled' || stage === 'failed';
}
export function requireActive(
  sessions: Map<string, InternalSession>,
  sessionId: string,
  nowMs: number,
): InternalSession {
  const entry = sessions.get(sessionId);
  if (!entry) throw new Error('calibration_session_not_found');
  if (nowMs >= entry.snapshot.expiresAtMs) {
    expireSession(entry, nowMs);
    throw new Error('calibration_session_expired');
  }
  if (entry.snapshot.stage === 'cancelled' || entry.snapshot.stage === 'failed') {
    throw new Error(`calibration_session_${entry.snapshot.stage}`);
  }
  return entry;
}
export function expireSession(entry: InternalSession, nowMs: number): void {
  updateSnapshot(entry, {
    stage: 'cancelled',
    recordingActive: false,
    errorMessage: 'calibration_session_expired',
    updatedAtMs: nowMs,
  });
}
export function updateSnapshot(
  entry: InternalSession,
  patch: Partial<CalibrationSessionSnapshot>,
): void {
  entry.snapshot = { ...entry.snapshot, ...patch };
  for (const listener of entry.listeners) {
    try {
      listener(entry.snapshot);
    } catch {
      /* isolate subscriber errors */
    }
  }
}
export function pruneExpired(sessions: Map<string, InternalSession>, nowMs = Date.now()): void {
  for (const [id, entry] of sessions.entries()) {
    if (nowMs >= entry.snapshot.expiresAtMs + 60_000) sessions.delete(id);
    else if (nowMs >= entry.snapshot.expiresAtMs && !isTerminal(entry.snapshot.stage)) {
      expireSession(entry, nowMs);
    }
  }
}
