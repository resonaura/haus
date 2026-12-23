/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useEffect, useMemo, useRef, useState } from 'react';
import { colorToken } from '@kgx/ir';
import {
  QrGraphic,
  RemoteButton,
  RemotePanel,
  RemoteSection,
  RemoteText,
  useViewingUnit,
} from '@kgx/ui';
import type { CameraQrEncoder } from '../camera/ports.js';
import { createHandoff, formatHandoff } from '../home/links/index.js';
import type { HomeDevice } from '../home/model.js';
import type { SimpleButton } from '@haus/ha/view/controls/simple';

/** Counts to the end of an offer, and says when it is over. */
function useTimeLeft(expiresAt: number | undefined): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (expiresAt === undefined) return undefined;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [expiresAt]);
  return expiresAt === undefined ? 0 : Math.max(0, Math.ceil((expiresAt - now) / 1000));
}

/**
 * The question before something is let in. A TV stands where everybody is, and its remote is
 * nobody's in particular. So the answer that does nothing has the focus, and the other way is the
 * phone of somebody, which has its own rights.
 */
export function GuardedAction({
  action,
  device,
  room,
  home,
  route,
  encodeQr,
  disabled,
  onConfirm,
  onClose,
}: {
  readonly action: SimpleButton;
  readonly device: HomeDevice;
  readonly room?: string;
  readonly home?: string;
  readonly route: `room:${string}` | 'devices';
  readonly encodeQr?: CameraQrEncoder;
  readonly disabled: boolean;
  readonly onConfirm: () => void;
  readonly onClose: () => void;
}) {
  const unit = useViewingUnit();
  const [handoff, setHandoff] = useState<ReturnType<typeof createHandoff>>();
  const left = useTimeLeft(handoff?.expiresAt);
  const link = handoff && left > 0 ? formatHandoff(handoff) : undefined;
  const code = useMemo(() => encodeQr?.(link), [encodeQr, link]);

  // The phone does it with the hub. Here it shows as everything does, by a new state.
  const before = useRef(device.stateKey);
  const done = handoff !== undefined && device.stateKey !== before.current;
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    if (!done) return undefined;
    const timer = setTimeout(() => close.current(), 1800);
    return () => clearTimeout(timer);
  }, [done]);

  const offer = () => {
    before.current = device.stateKey;
    setHandoff(
      createHandoff({ route, device: device.id, wish: action.intent, ...(home ? { home } : {}) }),
    );
  };
  if (handoff)
    return (
      <RemotePanel
        id="tv-handoff"
        title="Continue on your phone"
        detail={device.name}
        onClose={onClose}
      >
        {done ? (
          <RemoteText size={16} weight={600} lines={2}>
            {device.state}
          </RemoteText>
        ) : code ? (
          <>
            <QrGraphic
              data={code}
              sizePx={Math.round(190 * unit)}
              ariaLabel="Code to open this device in Haus on your phone"
            />
            <RemoteText size={13} lines={4} color={colorToken('textSecondary')}>
              {`Point the camera of your phone at the code. It opens ${device.name} in Haus, and you decide there. ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} left.`}
            </RemoteText>
          </>
        ) : (
          <RemoteText size={13} lines={3} color={colorToken('textSecondary')}>
            This code is no longer valid.
          </RemoteText>
        )}
        <RemoteSection>
          {!done && !code && encodeQr && (
            <RemoteButton id="tv-handoff-again" label="New code" tone="filled" onPress={offer} />
          )}
          <RemoteButton id="tv-handoff-close" label="Done" preferred onPress={onClose} />
        </RemoteSection>
      </RemotePanel>
    );
  return (
    <RemotePanel
      id="tv-guarded"
      title={`${action.label} ${device.name}?`}
      detail={room}
      onClose={onClose}
    >
      <RemoteText size={13} lines={4} color={colorToken('textSecondary')}>
        Everybody in this room can use this remote. Go on only when you want this now.
      </RemoteText>
      <RemoteSection>
        <RemoteButton id="tv-guarded-cancel" label="Cancel" wide preferred onPress={onClose} />
        {encodeQr && (
          <RemoteButton id="tv-guarded-phone" label="Continue on your phone" wide onPress={offer} />
        )}
        <RemoteButton
          id="tv-guarded-confirm"
          label={action.label}
          tone="danger"
          wide
          disabled={disabled}
          onPress={onConfirm}
        />
      </RemoteSection>
    </RemotePanel>
  );
}
