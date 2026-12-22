/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useRef, useState } from 'react';
import { embeddedAddress } from '@haus/core/hub';
import { KgxButton, Stack, Text, TextInput } from '@kgx/ui';

export type ProvisionWifi = (
  address: string,
  ssid: string,
  password: string,
  setupCode: string,
) => Promise<unknown>;

const targetOf = (address: string) => {
  try {
    return embeddedAddress(address);
  } catch {
    return undefined;
  }
};

/**
 * Gives a new hub the home's Wi-Fi. Kept apart from the address field, discovery and saved
 * sessions: the password goes to the hub whose fingerprint is in the address and nowhere else.
 */
export function NetworkSetup({
  address,
  onProvision,
}: {
  readonly address: string;
  readonly onProvision: ProvisionWifi;
}) {
  const [expanded, setExpanded] = useState(false);
  const [ssid, setSsid] = useState('');
  const [password, setPassword] = useState('');
  const [setupCode, setSetupCode] = useState('');
  const [note, setNote] = useState('');
  const [pending, setPending] = useState(false);
  const busy = useRef(false);
  const target = targetOf(address);
  if (!target) return null;

  const close = () => {
    setPassword('');
    setSetupCode('');
    setSsid('');
    setExpanded(false);
  };
  const submit = async () => {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    close();
    try {
      await onProvision(address, ssid, password, setupCode);
      setNote('Network saved. Rejoin your home Wi-Fi and find the Hub to pair this device.');
    } catch {
      setNote(
        'Network setup was not confirmed. Check the Hub and its setup network before retrying.',
      );
    } finally {
      busy.current = false;
      setPending(false);
    }
  };

  if (!expanded)
    return (
      <Stack gapPx={8}>
        {note && (
          <Text size={13} tone="secondary" role="status">
            {note}
          </Text>
        )}
        <KgxButton
          id="setup-wifi"
          disabled={pending}
          variant="plain"
          onPress={() => setExpanded(true)}
        >
          Set up Hub Wi-Fi
        </KgxButton>
      </Stack>
    );
  return (
    <Stack gapPx={8}>
      <Text size={13} tone="secondary">
        Join the Hub setup network first. Check the certificate fingerprint before you send your
        Wi-Fi details.
      </Text>
      <TextInput
        id="setup-network"
        ariaLabel="Wi-Fi name"
        value={ssid}
        placeholder="Home Wi-Fi name"
        onChange={setSsid}
      />
      <TextInput
        id="setup-password"
        ariaLabel="Wi-Fi password"
        inputType="password"
        value={password}
        placeholder="Wi-Fi password"
        onChange={setPassword}
      />
      <TextInput
        id="setup-pop"
        ariaLabel="Hub setup code"
        inputType="password"
        value={setupCode}
        placeholder="8-digit setup code"
        onChange={setSetupCode}
      />
      <KgxButton
        id="setup-send"
        disabled={!ssid || !/^\d{8}$/.test(setupCode)}
        onPress={() => void submit()}
      >
        {`Send to ${target.origin}`}
      </KgxButton>
      <KgxButton id="setup-cancel" variant="plain" onPress={close}>
        Cancel
      </KgxButton>
    </Stack>
  );
}
