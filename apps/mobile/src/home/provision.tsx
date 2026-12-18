/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { useRef, useState } from 'react';
import { KgxButton, Stack, Text, TextInput } from '@kgx/ui';
import { embeddedAddress } from '@haus/core/hub';
import type { MobileHubSessionManager } from '../auth/hub-session.js';

/** Deliberately separate from address input, discovery and saved client credentials. */
export function NetworkSetup({
  address,
  manager,
}: {
  address: string;
  manager: () => MobileHubSessionManager;
}) {
  const [expanded, expand] = useState(false);
  const [ssid, setName] = useState('');
  const [password, setPassword] = useState('');
  const [pop, setPop] = useState('');
  const [pending, setPending] = useState(false);
  const [note, setNote] = useState('');
  const busy = useRef(false);
  let target;
  try {
    target = embeddedAddress(address);
  } catch {
    return null;
  }
  if (!target) return null;
  const clear = () => {
    setPassword('');
    setPop('');
    setName('');
    expand(false);
  };
  const submit = async () => {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    clear();
    try {
      await manager().provisionWifi(address, ssid, password, pop);
      setNote('Network saved. Rejoin your home Wi-Fi and find the Hub to pair this phone.');
    } catch {
      setNote(
        'Network setup was not confirmed. Check the Hub and its setup network before retrying.',
      );
    } finally {
      busy.current = false;
      setPending(false);
    }
  };
  if (expanded)
    return (
      <Stack gapPx={8}>
        <Text>
          Join the Hub setup network first. Verify the certificate fingerprint before sending your
          Wi-Fi details.
        </Text>
        <TextInput
          id="setup-network"
          ariaLabel="Wi-Fi name"
          value={ssid}
          placeholder="Home Wi-Fi name"
          onChange={setName}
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
          value={pop}
          placeholder="8-digit setup code"
          onChange={setPop}
        />
        <KgxButton
          id="setup-send"
          disabled={!ssid || !/^\d{8}$/.test(pop)}
          onPress={() => void submit()}
        >
          Send to {target.origin}
        </KgxButton>
        <KgxButton id="setup-cancel" variant="plain" onPress={clear}>
          Cancel
        </KgxButton>
      </Stack>
    );
  return (
    <Stack gapPx={8}>
      {note && <Text>{note}</Text>}
      <KgxButton id="setup-wifi" disabled={pending} variant="plain" onPress={() => expand(true)}>
        Set up Hub Wi-Fi
      </KgxButton>
    </Stack>
  );
}
