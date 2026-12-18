/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { useEffect, useState } from 'react';
import { AppState } from 'react-native';
import { KgxButton, KgxUiProvider } from '@kgx/ui';
import { REACT_NATIVE_CONTENT_HOST } from '@kgx/renderer-mobile';
import { parsePairingRequests, type PendingPairingRequest } from '@haus/core/transport';
import { isRecord } from '@haus/core/record';
import { EmbeddedDeviceDialog, PortablePairingRequestDialog } from '@haus/ui/components';
import type { MobileHomeRuntime } from './mobile-home.js';

/** Administrator-only invalidations. Setup codes never enter the offline replica. */
export function HubPrompts({ runtime, dark }: { runtime: MobileHomeRuntime; dark: boolean }) {
  const [pending, setPending] = useState<PendingPairingRequest>();
  const [device, setDevice] = useState(false);
  const [error, setError] = useState(false);
  const request = runtime.requestHub;
  useEffect(() => {
    if (!runtime.subscribePairing || !request) return;
    let epoch = 0;
    let shown: unknown;
    const refresh = async () => {
      if (AppState.currentState !== 'active') return;
      const token = ++epoch;
      try {
        const clients = await request('GET', '/api/auth/pairing-requests');
        if (epoch !== token) return;
        setPending(parsePairingRequests(clients)[0]);
        const data = await request('GET', '/api/commissioning/requests');
        if (epoch !== token || !isRecord(data) || !Array.isArray(data.requests)) return;
        const next = data.requests[0];
        if (isRecord(next) && next.requestId !== shown) {
          shown = next.requestId;
          setDevice(true);
        }
      } catch {
        if (epoch === token) setPending(undefined);
      }
    };
    const unsub = runtime.subscribePairing(() => void refresh());
    void refresh();
    const listener = AppState.addEventListener('change', (state) => {
      if (state === 'active') void refresh();
      else {
        ++epoch;
        setPending(undefined);
        setDevice(false);
        shown = undefined;
      }
    });
    return () => {
      ++epoch;
      unsub();
      listener.remove();
    };
  }, [request, runtime]);
  if (!request || !runtime.subscribePairing) return null;
  const decide = async (sessionId: string, approve: boolean) => {
    try {
      const result = await request(
        'POST',
        '/api/auth/pairing-requests/' + (approve ? 'approve' : 'dismiss'),
        { sessionId, ...(approve ? { role: 'member' } : {}) },
      );
      setPending(
        approve && isRecord(result) && typeof result.challengeCode === 'string'
          ? { sessionId, challengeCode: result.challengeCode, approved: true }
          : undefined,
      );
      setError(false);
    } catch {
      setPending(undefined);
      setError(true);
    }
  };
  return (
    <KgxUiProvider contentHost={REACT_NATIVE_CONTENT_HOST} mode={dark ? 'dark' : 'light'}>
      <KgxButton variant="plain" id="hub-add-device" onPress={() => setDevice(true)}>
        Add device
      </KgxButton>
      {error && (
        <KgxButton id="hub-pairing-failed" onPress={() => setError(false)}>
          Pairing request no longer available. Dismiss
        </KgxButton>
      )}
      {pending ? (
        <PortablePairingRequestDialog
          request={pending}
          onApprove={(id) => void decide(id, true)}
          onDismiss={(id) => void decide(id, false)}
        />
      ) : device ? (
        <EmbeddedDeviceDialog
          request={(method, path, data) => request(method, '/api/' + path, data)}
          onClose={() => setDevice(false)}
        />
      ) : null}
    </KgxUiProvider>
  );
}
