/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  Box,
  HausButton,
  HausDialog,
  HausSpinner,
  Row,
  SelectInput,
  Stack,
  Text,
  QrGraphic,
} from '../../../primitives/index.js';
import { corners, insets, pct, px, rgba } from '../../../ir/geometry.js';
import { UiIcon } from '../../icon.js';
import { cameraGlass } from '../surfaces.js';
import { CameraQrSession, cameraReconnectFailure, type CameraReconnectPort } from './session.js';
export * from './session.js';

export function CameraReconnectDialog({
  port,
  title,
  onClose,
  onConnected,
}: {
  readonly port: CameraReconnectPort;
  readonly title: string;
  readonly onClose: () => void;
  readonly onConnected: () => void | Promise<void>;
}) {
  const callback = useRef(onConnected);
  callback.current = onConnected;
  const session = useMemo(() => new CameraQrSession(port, () => callback.current()), [port]);
  const state = useSyncExternalStore(session.subscribe, session.snapshot, session.snapshot);
  useEffect(() => {
    void session.open();
    return () => session.close();
  }, [session]);
  const pending = state.phase === 'loading' || state.phase === 'connected';
  return (
    <HausDialog
      title={`Reconnect ${title}`}
      eyebrow="CAMERA ACCOUNT"
      size="sm"
      backdrop="blur"
      onClose={onClose}
    >
      <Stack
        id="camera-reconnect-content"
        gapPx={14}
        style={{ layout: { padding: insets(6, 20, 20, 20), width: pct(100) } }}
      >
        <Text size={12}>
          Open Smart Life or Tuya Smart, tap +, then Scan. Confirm the camera account sign-in on
          your phone.
        </Text>
        {state.regions.length > 0 && (
          <SelectInput
            ariaLabel="Camera account region"
            value={state.region}
            disabled={pending}
            options={state.regions.map((region) => ({
              value: region.id,
              label: `${region.name} (${region.id})`,
            }))}
            onChange={(region) => void session.open(region)}
          />
        )}
        {state.qr && (
          <Row justify="center">
            <QrGraphic
              id="camera-account-qr"
              data={state.qr}
              sizePx={196}
              ariaLabel="Camera account QR code"
            />
          </Row>
        )}
        {state.phase !== 'error' && (
          <Row gapPx={8} align="center" role="status">
            <HausSpinner size={15} />
            <Text size={12}>
              {state.phase === 'loading'
                ? 'Generating camera QR code…'
                : state.phase === 'connected'
                  ? 'Signed in. Reconnecting your camera…'
                  : (state.message ?? 'Waiting for confirmation on your phone…')}
            </Text>
          </Row>
        )}
        {state.message && state.phase === 'error' && (
          <Text role="alert" size={12}>
            {state.message}
          </Text>
        )}
        <Row gapPx={8} justify="end">
          <HausButton variant="ghost" onPress={onClose}>
            Close
          </HausButton>
          <HausButton variant="secondary" isDisabled={pending} onPress={() => void session.open()}>
            {state.phase === 'connected' ? 'Reconnect camera' : 'Refresh QR'}
          </HausButton>
        </Row>
      </Stack>
    </HausDialog>
  );
}

export function CameraReconnectAction({
  port,
  title,
  onConnected,
}: {
  readonly port: CameraReconnectPort;
  readonly title: string;
  readonly onConnected: () => void | Promise<void>;
}) {
  const [open, setOpen] = useState(false),
    [supported, setSupported] = useState(false);
  useEffect(() => {
    const scope = new AbortController();
    setSupported(false);
    void port.info(scope.signal).then(
      (info) => {
        if (!scope.signal.aborted) setSupported(info.options.includes('qr'));
      },
      () => {
        if (!scope.signal.aborted) setSupported(false);
      },
    );
    return () => scope.abort();
  }, [port]);
  if (!supported) return null;
  return (
    <>
      <HausButton
        size="sm"
        variant="secondary"
        id="camera-reconnect-qr"
        onPress={() => setOpen(true)}
      >
        <UiIcon name="qr-code" size={14} />
        Reconnect QR
      </HausButton>
      {open && (
        <CameraReconnectDialog
          port={port}
          title={title}
          onClose={() => setOpen(false)}
          onConnected={async () => {
            await onConnected();
            setOpen(false);
          }}
        />
      )}
    </>
  );
}

export function CameraOfflinePanel({
  message = 'Camera is offline.',
  title,
  port,
  onRetry,
}: {
  readonly message?: string;
  readonly title: string;
  readonly port?: CameraReconnectPort;
  readonly onRetry: () => void | Promise<void>;
}) {
  const [pending, setPending] = useState(false),
    [error, setError] = useState<string>();
  const scope = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => scope.current?.abort(), []);
  const retry = async () => {
    if (pending) return;
    const current = (scope.current = new AbortController());
    setPending(true);
    setError(undefined);
    try {
      if (port) await port.request({ action: 'retry' }, current.signal);
      if (!current.signal.aborted) await onRetry();
    } catch (reason) {
      if (!current.signal.aborted) setError(cameraReconnectFailure(reason).message);
    } finally {
      if (!current.signal.aborted) setPending(false);
    }
  };
  return (
    <Box
      id="camera-offline-overlay"
      style={{
        layout: {
          position: 'absolute',
          inset: insets(0),
          alignItems: 'center',
          justifyContent: 'center',
          padding: insets(16),
        },
        pointerEvents: 'none',
      }}
    >
      <Stack
        id="camera-offline-panel"
        align="center"
        gapPx={10}
        role="alert"
        style={{
          layout: { padding: insets(14, 18), maxWidth: px(460) },
          corners: corners(16),
          material: cameraGlass(0.72),
          pointerEvents: 'auto',
        }}
      >
        <UiIcon name="alert-circle" size={20} color="rgba(255,255,255,0.84)" />
        <Text
          size={12}
          style={{ typography: { color: rgba(255, 255, 255, 0.94), align: 'center' } }}
        >
          {error ?? message}
        </Text>
        <Row gapPx={8} align="center" justify="center">
          <HausButton
            size="sm"
            variant="secondary"
            isPending={pending}
            isDisabled={pending}
            onPress={() => void retry()}
          >
            Retry
          </HausButton>
          {port && <CameraReconnectAction port={port} title={title} onConnected={onRetry} />}
        </Row>
      </Stack>
    </Box>
  );
}
