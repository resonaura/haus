/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { DiscoveredHomeServer, HomeOnboardingConnectRequest } from '@haus/ui/components';
import { colorToken, insets, pct, px, SolidMaterial, TV_SAFE_PART } from '@kgx/ir';
import {
  Box,
  RemoteButton,
  RemoteScope,
  RemoteSection,
  RemoteText,
  RemoteTile,
  useAdaptive,
  useKgxUi,
  useViewingUnit,
} from '@kgx/ui';

/** Codes are eight signs of these, as the device that lets the TV in shows them. */
const CODE_KEYS = [...'0123456789ABCDEF'];
const CODE_LENGTH = 8;
/** An address in the home network, for a TV that cannot search it. */
const ADDRESS_KEYS = [...'1234567890.:'];
const ADDRESS_LENGTH = 21;

export interface TvOnboardingProps {
  readonly servers: readonly DiscoveredHomeServer[];
  readonly scanning: boolean;
  readonly busy: boolean;
  /** The hub that waits for a code. */
  readonly pairingUrl: string | null;
  readonly error: string | null;
  readonly onScan: () => void;
  readonly onConnect: (request: HomeOnboardingConnectRequest) => void;
  readonly onCancelPairing: () => void;
  readonly onExploreDemo?: () => void;
}

/** What is typed, and the few keys it takes. */
function Keypad({
  keys,
  shown,
  busy,
  label,
  onType,
  onDelete,
  children,
}: {
  readonly keys: readonly string[];
  readonly shown: string;
  readonly busy: boolean;
  readonly label: string;
  readonly onType: (key: string) => void;
  readonly onDelete: () => void;
  readonly children: ReactNode;
}) {
  const unit = useViewingUnit();
  return (
    <>
      <Box ariaLabel={label} ariaLive="polite">
        <RemoteText size={30} weight={700}>
          {shown}
        </RemoteText>
      </Box>
      <Box style={{ layout: { width: px(410 * unit) } }}>
        <RemoteSection>
          {keys.map((key, index) => (
            <RemoteButton
              key={key}
              id={`tv-key-${key}`}
              label={key}
              preferred={index === 0}
              disabled={busy}
              onPress={() => onType(key)}
            />
          ))}
        </RemoteSection>
      </Box>
      <RemoteSection>
        <RemoteButton
          id="tv-key-delete"
          label="Delete"
          disabled={busy}
          repeats
          onPress={onDelete}
        />
        {children}
      </RemoteSection>
    </>
  );
}

/**
 * Coming into a home from a TV. Nobody types an address or a password with a remote: the TV finds
 * the hub, somebody who is already in the home lets it in, and the code from their screen is
 * entered on one of sixteen keys.
 */
export function TvOnboarding({
  servers,
  scanning,
  busy,
  pairingUrl,
  error,
  onScan,
  onConnect,
  onCancelPairing,
  onExploreDemo,
}: TvOnboardingProps) {
  const unit = useViewingUnit();
  const { width, height } = useAdaptive(
    (environment) => environment.window,
    (a, b) => a.width === b.width && a.height === b.height,
  );
  const [code, setCode] = useState('');
  const [address, setAddress] = useState<string>();
  useEffect(() => setCode(''), [pairingUrl]);
  const type = (key: string) => {
    const next = (code + key).slice(0, CODE_LENGTH);
    setCode(next);
    if (next.length === CODE_LENGTH && code.length < CODE_LENGTH && pairingUrl)
      onConnect({ address: pairingUrl, code: next, explicitHa: false });
  };
  const { host } = useKgxUi();
  const typing = pairingUrl !== null || address !== undefined;
  const leave = useRef<() => void>(undefined);
  leave.current = () => (pairingUrl ? onCancelPairing() : setAddress(undefined));
  // On the first page Back belongs to the system, and leaves the app.
  useEffect(
    () => (typing ? host.subscribeEscape?.(() => leave.current?.()) : undefined),
    [host, typing],
  );
  const server = servers.find((entry) => entry.url === pairingUrl);
  return (
    <RemoteScope
      key={pairingUrl ?? (address === undefined ? 'find' : 'address')}
      id="tv-onboarding"
      modal
      ariaLabel="Connect your home"
      style={{
        layout: {
          display: 'flex',
          direction: 'column',
          gap: px(16 * unit),
          width: px(width),
          height: px(height),
          overflowY: 'auto',
          scrollbarVisibility: 'hidden',
          padding: insets(Math.round(height * TV_SAFE_PART * 1.6), Math.round(width * 0.1)),
        },
        material: new SolidMaterial(colorToken('canvas')),
      }}
    >
      <RemoteText size={26} weight={700} heading>
        {pairingUrl ? `Let this TV into ${server?.name ?? 'your home'}` : 'Connect your home'}
      </RemoteText>
      <Box style={{ layout: { maxWidth: pct(80) } }}>
        <RemoteText size={14} lines={3} color={colorToken('textSecondary')}>
          {pairingUrl
            ? 'Open Haus on a phone that is already in this home. It shows a code for this TV. Enter it here.'
            : 'The TV and the hub have to be in the same network.'}
        </RemoteText>
      </Box>
      {error && (
        <Box role="alert">
          <RemoteText size={14} lines={3} color={colorToken('critical')}>
            {error}
          </RemoteText>
        </Box>
      )}
      {pairingUrl && (
        <Keypad
          keys={CODE_KEYS}
          shown={code.padEnd(CODE_LENGTH, '·').replace(/(.{4})/, '$1 ')}
          label={`${code.length} of ${CODE_LENGTH} signs`}
          busy={busy}
          onType={type}
          onDelete={() => setCode((typed) => typed.slice(0, -1))}
        >
          <RemoteButton id="tv-key-cancel" label="Cancel" onPress={onCancelPairing} />
        </Keypad>
      )}
      {!pairingUrl && address !== undefined && (
        <Keypad
          keys={ADDRESS_KEYS}
          shown={address || 'Address of the hub'}
          label={address || 'No address yet'}
          busy={busy}
          onType={(key) => setAddress((address + key).slice(0, ADDRESS_LENGTH))}
          onDelete={() => setAddress(address.slice(0, -1))}
        >
          <RemoteButton
            id="tv-address-connect"
            label={busy ? 'Connecting…' : 'Connect'}
            tone="filled"
            disabled={busy || !/^\d{1,3}(\.\d{1,3}){3}(:\d{1,5})?$/.test(address)}
            onPress={() => onConnect({ address, explicitHa: false })}
          />
          <RemoteButton id="tv-address-back" label="Back" onPress={() => setAddress(undefined)} />
        </Keypad>
      )}
      {!pairingUrl && address === undefined && (
        <>
          {servers.length > 0 && (
            <RemoteSection title="Found in your network">
              {servers.map((entry, index) => (
                <RemoteTile
                  key={entry.id}
                  id={`tv-server-${entry.id}`}
                  title={entry.name}
                  detail={busy ? 'Connecting…' : entry.url.replace(/^https?:\/\//, '')}
                  preferred={index === 0}
                  width={220}
                  onPress={() => {
                    if (!busy) onConnect({ address: entry.url, explicitHa: false });
                  }}
                />
              ))}
            </RemoteSection>
          )}
          {servers.length === 0 && (
            <RemoteText size={14} color={colorToken('textSecondary')}>
              {scanning ? 'Looking for hubs…' : 'No hub has been found.'}
            </RemoteText>
          )}
          <RemoteSection>
            <RemoteButton
              id="tv-scan"
              label={scanning ? 'Looking…' : 'Look again'}
              preferred={servers.length === 0}
              onPress={() => {
                if (!scanning) onScan();
              }}
            />
            <RemoteButton id="tv-address" label="Enter an address" onPress={() => setAddress('')} />
            {onExploreDemo && (
              <RemoteButton id="tv-demo" label="Explore a demo home" onPress={onExploreDemo} />
            )}
          </RemoteSection>
        </>
      )}
    </RemoteScope>
  );
}
