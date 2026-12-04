/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { isValidMediaSafeId, type CalibrationSessionSnapshot } from '@haus/core/media';
import {
  checkMobileMicrophonePermission,
  measureMobileAmbientNoise,
  measureMobileChirpArrival,
  requestMobileMicrophonePermission,
  startMobileCalibrationCapture,
  stopMobileCalibrationCapture,
} from '../../modules/haus-audio/src/index.js';

function isAllowedCalibrationOrigin(origin: string): boolean {
  try {
    const parsed = new URL(origin);
    if (parsed.protocol === 'https:') return true;
    if (parsed.protocol === 'http:') {
      const h = parsed.hostname.toLowerCase();
      return h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '[::1]';
    }
    return false;
  } catch {
    return false;
  }
}

interface ClaimResponse {
  readonly participantToken: string;
  readonly snapshot: CalibrationSessionSnapshot;
}

/**
 * Native Haus Mobile acoustic calibration screen for `haus://calibrate?session=...&hub=...&token=...`.
 * Claims the one-time QR credential, captures continuous microphone PCM via `AudioRecord` (Android)
 * or `AVAudioEngine` (iOS), runs local matched-filter arrival analysis inside bounded transient
 * native buffers (zero household audio persisted or transmitted), submits sample-clock arrival
 * results, executes post-apply verification, and stops microphone capture on any exit/background.
 */
export default function MobileCalibrationScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{
    session?: string;
    hub?: string;
    token?: string;
  }>();
  const sessionId = typeof params.session === 'string' ? params.session : '';
  const hubOrigin = typeof params.hub === 'string' ? params.hub.replace(/\/+$/, '') : '';
  const initialToken = typeof params.token === 'string' ? params.token : '';

  const [snapshot, setSnapshot] = useState<CalibrationSessionSnapshot | undefined>();
  const [micGranted, setMicGranted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [micActive, setMicActive] = useState(false);
  const [statusMessage, setStatusMessage] = useState(
    'Hold your phone at your listening position to align speaker arrival timing.',
  );
  const [error, setError] = useState<string | undefined>();

  const bearerTokenRef = useRef<string>(initialToken);
  const claimedRef = useRef<boolean>(false);
  const abortedRef = useRef<boolean>(false);

  const originTrusted = isAllowedCalibrationOrigin(hubOrigin);
  const validParams = Boolean(
    sessionId && isValidMediaSafeId(sessionId) && originTrusted && initialToken.length >= 32,
  );

  const stopCaptureSafely = useCallback(async () => {
    setMicActive(false);
    await stopMobileCalibrationCapture().catch(() => false);
  }, []);

  const callCalibrationApi = useCallback(
    async <T = CalibrationSessionSnapshot,>(
      suffix: string,
      method: 'GET' | 'POST' = 'GET',
      body?: Record<string, unknown>,
    ): Promise<T> => {
      const res = await fetch(
        `${hubOrigin}/api/media/calibration/sessions/${encodeURIComponent(sessionId)}${suffix}`,
        {
          method,
          headers: {
            Authorization: `Bearer ${bearerTokenRef.current}`,
            ...(body ? { 'Content-Type': 'application/json' } : {}),
          },
          ...(body ? { body: JSON.stringify(body) } : {}),
        },
      );
      if (!res.ok) {
        let detail = `${res.status}`;
        try {
          const parsed = (await res.json()) as { error?: string; message?: string };
          detail = parsed.error ?? parsed.message ?? detail;
        } catch {
          // ignore non-json error body
        }
        throw new Error(`Calibration request failed (${detail})`);
      }
      return (await res.json()) as T;
    },
    [hubOrigin, sessionId],
  );

  const ensureClaimed = useCallback(async (): Promise<CalibrationSessionSnapshot> => {
    if (claimedRef.current && snapshot) return snapshot;
    const claimed = await callCalibrationApi<ClaimResponse>('/claim', 'POST', {
      clientKind: 'mobile-app',
      deviceLabel: Platform.OS === 'ios' ? 'Haus iOS App' : 'Haus Android App',
    });
    bearerTokenRef.current = claimed.participantToken;
    claimedRef.current = true;
    setSnapshot(claimed.snapshot);
    return claimed.snapshot;
  }, [callCalibrationApi, snapshot]);

  useEffect(() => {
    if (!validParams) return;
    let cancelled = false;
    abortedRef.current = false;
    void checkMobileMicrophonePermission().then((ok) => {
      if (!cancelled) setMicGranted(ok);
    });
    void ensureClaimed().catch((err: unknown) => {
      if (!cancelled) {
        setError(err instanceof Error ? err.message : 'Unable to claim calibration session.');
      }
    });
    const sub = AppState.addEventListener('change', (nextState) => {
      if (nextState !== 'active') {
        abortedRef.current = true;
        void stopCaptureSafely();
      }
    });
    return () => {
      cancelled = true;
      abortedRef.current = true;
      sub.remove();
      void stopCaptureSafely();
    };
  }, [validParams, ensureClaimed, stopCaptureSafely]);

  const runFullNativeCalibration = async () => {
    if (busy || !validParams) return;
    setBusy(true);
    setError(undefined);
    abortedRef.current = false;

    try {
      const activeSnap = await ensureClaimed();
      const granted = micGranted || (await requestMobileMicrophonePermission());
      setMicGranted(granted);
      if (!granted) {
        setError('Microphone permission is required to measure speaker arrival timing.');
        return;
      }

      setStatusMessage('Starting native raw microphone capture...');
      const captureState = await startMobileCalibrationCapture(activeSnap.chirpSpec.sampleRate);
      setMicActive(true);

      let current = await callCalibrationApi<CalibrationSessionSnapshot>('/connect-mic', 'POST', {
        micLabel:
          captureState.inputRouteName ??
          (Platform.OS === 'ios' ? 'iPhone Microphone' : 'Android Microphone'),
        captureMode: 'mobile-app',
        capabilities: {
          sampleRate: captureState.sampleRate,
          channelCount: captureState.channelCount,
          echoCancellation: captureState.echoCancellation,
          noiseSuppression: captureState.noiseSuppression,
          autoGainControl: captureState.autoGainControl,
          processingControlled: captureState.processingControlled,
          captureMechanism: 'native-mobile',
        },
      });
      setSnapshot(current);

      setStatusMessage('Measuring ambient room noise...');
      const ambient = await measureMobileAmbientNoise(600);
      current = await callCalibrationApi<CalibrationSessionSnapshot>('/ambient', 'POST', {
        rmsDbfs: ambient.ambientDbfs,
        acceptable: ambient.acceptable,
        ...(ambient.acceptable ? {} : { reason: 'Room noise too loud; try a quieter moment.' }),
      });
      setSnapshot(current);
      if (!ambient.acceptable) {
        setError('Ambient noise is too loud for accurate measurement. Retry in a quieter moment.');
        return;
      }

      const spec = current.chirpSpec;
      for (let i = 0; i < current.targets.length; i++) {
        if (abortedRef.current) return;
        const target = current.targets[i]!;
        const trials = Math.min(3, Math.max(1, spec.trialsPerSpeaker));
        for (let t = 0; t < trials; t++) {
          if (abortedRef.current) return;
          setStatusMessage(
            `Measuring ${target.label} (${t + 1}/${trials}) — stay still at listening position...`,
          );
          const windowPromise = measureMobileChirpArrival({
            windowMs: Math.max(600, spec.durationMs + 550),
            chirpDurationMs: spec.durationMs,
            startHz: spec.startHz,
            endHz: spec.endHz,
          });
          await callCalibrationApi('/probe', 'POST', { speakerIndex: i });
          const arrival = await windowPromise;
          if (abortedRef.current) return;

          current = await callCalibrationApi<CalibrationSessionSnapshot>('/measurement', 'POST', {
            endpointId: target.endpointId,
            measurement: {
              valid: arrival.accepted,
              delayMs: Number(arrival.arrivalOffsetMs.toFixed(3)),
              delaySamples: arrival.arrivalSamplePosition - arrival.captureStartSamplePosition,
              snrDb: Number(arrival.snrDb.toFixed(2)),
              confidence: Number(arrival.confidence.toFixed(3)),
              clipped: arrival.clipped,
              directPathSelected: arrival.accepted,
              captureStartSamplePosition: arrival.captureStartSamplePosition,
              arrivalSamplePosition: arrival.arrivalSamplePosition,
              sampleRate: arrival.sampleRate,
              clockDomain: 'mobile-audio-hardware',
              ...(arrival.accepted ? {} : { rejectionReason: arrival.rejectedReason || 'low_snr' }),
            },
          });
          setSnapshot(current);
          if (current.stage === 'cancelled') return;
        }
      }

      setStatusMessage('Applying calculated delays and running verification pass...');
      const appliedSnap = await callCalibrationApi<CalibrationSessionSnapshot>(
        '/apply',
        'POST',
        {},
      );
      setSnapshot(appliedSnap);

      const verificationArrivals: Array<{
        readonly endpointId: string;
        readonly arrivalMs: number;
      }> = [];
      for (let i = 0; i < appliedSnap.targets.length; i++) {
        if (abortedRef.current) return;
        const target = appliedSnap.targets[i]!;
        const verifyPromise = measureMobileChirpArrival({
          windowMs: Math.max(600, spec.durationMs + 550),
          chirpDurationMs: spec.durationMs,
          startHz: spec.startHz,
          endHz: spec.endHz,
        });
        await callCalibrationApi('/probe', 'POST', { speakerIndex: i });
        const verifyArrival = await verifyPromise;
        if (verifyArrival.accepted) {
          verificationArrivals.push({
            endpointId: target.endpointId,
            arrivalMs: Number(verifyArrival.arrivalOffsetMs.toFixed(3)),
          });
        }
      }

      const finalSnap = await callCalibrationApi<CalibrationSessionSnapshot>('/finalize', 'POST', {
        verificationArrivals,
      });
      setSnapshot(finalSnap);
      setStatusMessage(
        finalSnap.stage === 'completed'
          ? `Calibration verified. Residual skew: ${finalSnap.verificationResidualMs ?? 0} ms.`
          : (finalSnap.errorMessage ??
              'Calibration verification failed; previous delays restored.'),
      );
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Native calibration failed.');
    } finally {
      await stopCaptureSafely();
      setBusy(false);
    }
  };

  const handleCancel = async () => {
    abortedRef.current = true;
    await stopCaptureSafely();
    if (validParams) {
      await callCalibrationApi('/cancel', 'POST', { reason: 'cancelled_from_mobile_app' }).catch(
        () => undefined,
      );
    }
    router.back();
  };

  return (
    <ScrollView contentContainerStyle={styles.container}>
      <View style={styles.card}>
        <Text style={styles.eyebrow}>HAUS ACOUSTIC CALIBRATION</Text>
        <Text style={styles.title}>
          {snapshot?.stage === 'completed'
            ? 'Calibration Complete'
            : snapshot?.stage === 'failed'
              ? 'Calibration Rolled Back'
              : 'Listening Position Mic'}
        </Text>
        <Text style={styles.body}>{error ?? statusMessage}</Text>
        {micActive && (
          <View style={styles.recPill}>
            <Text style={styles.recText}>Microphone Active (Local Analysis Only)</Text>
          </View>
        )}
        {!originTrusted && hubOrigin.length > 0 && (
          <Text style={styles.error}>
            Refused insecure calibration Hub URL. Connect over trusted HTTPS.
          </Text>
        )}
        {!validParams && originTrusted && (
          <Text style={styles.error}>
            Invalid calibration link. Scan a fresh QR code from Haus on your desktop.
          </Text>
        )}
        {snapshot && snapshot.targets.length > 0 && (
          <View style={styles.targetList}>
            {snapshot.targets.map((t) => (
              <View key={t.endpointId} style={styles.targetRow}>
                <Text style={styles.targetLabel}>{t.label}</Text>
                <Text style={styles.targetStatus}>
                  {t.status === 'measured'
                    ? `+${t.computedCompensationDelayMs ?? t.measuredRelativeMs ?? 0} ms`
                    : t.status}
                </Text>
              </View>
            ))}
          </View>
        )}
        {validParams && snapshot?.stage !== 'completed' && (
          <Pressable
            style={[styles.primaryBtn, busy && styles.disabledBtn]}
            disabled={busy}
            onPress={() => void runFullNativeCalibration()}
          >
            <Text style={styles.primaryText}>
              {busy
                ? 'Measuring Speakers...'
                : micGranted
                  ? 'Start Native Calibration'
                  : 'Allow Microphone & Begin'}
            </Text>
          </Pressable>
        )}
        <Pressable style={styles.dangerBtn} onPress={() => void handleCancel()}>
          <Text style={styles.dangerText}>Stop &amp; Close</Text>
        </Pressable>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flexGrow: 1, backgroundColor: '#0b0c0f', padding: 20, justifyContent: 'center' },
  card: {
    backgroundColor: '#15171d',
    borderRadius: 18,
    padding: 20,
    gap: 12,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.08)',
  },
  eyebrow: { color: '#9898a6', fontSize: 11, fontWeight: '600', letterSpacing: 1 },
  title: { color: '#f5f5f7', fontSize: 22, fontWeight: '600' },
  body: { color: '#b4b4c0', fontSize: 14, lineHeight: 20 },
  error: { color: '#ff6961', fontSize: 13 },
  recPill: {
    alignSelf: 'flex-start',
    backgroundColor: 'rgba(255,69,58,0.18)',
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  recText: { color: '#ff6961', fontSize: 12, fontWeight: '600' },
  targetList: { gap: 6 },
  targetRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    backgroundColor: 'rgba(255,255,255,0.04)',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  targetLabel: { color: '#f5f5f7', fontSize: 13, fontWeight: '500' },
  targetStatus: { color: '#9898a6', fontSize: 12 },
  primaryBtn: {
    backgroundColor: '#0a84ff',
    borderRadius: 12,
    paddingVertical: 14,
    alignItems: 'center',
  },
  disabledBtn: { opacity: 0.5 },
  primaryText: { color: '#ffffff', fontSize: 15, fontWeight: '600' },
  dangerBtn: {
    backgroundColor: 'rgba(255,69,58,0.16)',
    borderRadius: 12,
    paddingVertical: 12,
    alignItems: 'center',
  },
  dangerText: { color: '#ff6961', fontSize: 14, fontWeight: '600' },
});
