/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useEffect, useState } from 'react';
import {
  DirectLights,
  validLocalAddress,
  type LocalPort,
  type HausDevice,
} from '@haus/core/device';
import { KgxButton, Stack, Text, Row } from '@kgx/ui';
import { OnboardingField } from './parts.js';

export function DirectPanel({
  port,
  onBack,
}: {
  readonly port: LocalPort;
  readonly onBack: () => void;
}) {
  const [ip, setIp] = useState('');
  const [busy, setBusy] = useState(false);
  const [lights, setLights] = useState<DirectLights>();
  const [device, setDevice] = useState<HausDevice>();
  const [notice, setNotice] = useState('');
  useEffect(() => {
    let mounted = true;
    const client = new DirectLights(port);
    setLights(client);
    void client
      .lastAddress()
      .then((saved) => {
        if (mounted) setIp((prev) => prev || saved);
      })
      .catch(() => {
        if (mounted) setNotice('Saved address is unavailable.');
      });
    return () => {
      mounted = false;
      client.close();
    };
  }, [port]);
  const endpoint = device?.endpoints[0];
  const on = endpoint?.readings.on_off?.value === true;
  const level = endpoint?.readings.brightness?.value;
  const run = async (action: () => Promise<HausDevice>) => {
    if (busy) return;
    setBusy(true);
    setNotice('');
    try {
      const next = await action();
      setDevice(next);
      if (lights && port.saveAddress) {
        try {
          await lights.remember(ip);
        } catch {
          setNotice('Connected. The address could not be saved.');
        }
      }
    } catch {
      setDevice(undefined);
      setNotice(
        'Could not confirm the light’s state. Check its address, local network access and power before trying again.',
      );
    } finally {
      setBusy(false);
    }
  };
  const read = () => {
    if (lights && validLocalAddress(ip))
      void run(() => (device ? lights.refresh(device.id) : lights.connect(ip)));
  };
  const command = (operation: string, value?: number) => {
    if (!endpoint || !lights) return;
    void run(() =>
      lights.execute({
        id: String(Date.now()),
        endpointId: endpoint.id,
        capabilityId: value === undefined ? 'on_off' : 'brightness',
        operation,
        arguments: value === undefined ? {} : { value },
      }),
    );
  };
  return (
    <Stack gapPx={16}>
      <Text size={22} weight={600}>
        Control a WLED light
      </Text>
      <Text size={13} tone="muted">
        Use a trusted local network. WLED uses unencrypted HTTP. Controls work while this screen is
        active.
      </Text>
      <OnboardingField
        id="local-address"
        label="Light IP address"
        placeholder="192.168.1.50"
        icon="globe"
        value={ip}
        maxLength={15}
        disabled={busy}
        onChange={(value) => {
          setDevice(undefined);
          setIp(value);
          setNotice('');
        }}
        onSubmit={read}
      />
      <KgxButton
        id="local-read"
        variant="filled"
        loading={busy}
        disabled={!lights || busy || !validLocalAddress(ip)}
        onPress={read}
      >
        {device ? 'Refresh state' : 'Check light'}
      </KgxButton>
      {notice ? <Text size={13}>{notice}</Text> : null}
      {device && (
        <Stack gapPx={10}>
          <Text size={16} weight={600}>
            {device.name} · {on ? 'On' : 'Off'}
          </Text>
          <Text size={12} tone="muted">
            Device {device.source.externalId} · Brightness{' '}
            {typeof level === 'number' ? Math.round((level * 100) / 255) : 0}%
          </Text>
          <KgxButton
            id="local-power"
            variant="filled"
            disabled={busy}
            onPress={() => command(on ? 'turn_off' : 'turn_on')}
          >
            {on ? 'Turn off' : 'Turn on'}
          </KgxButton>
          <Row gapPx={8}>
            {[25, 50, 100].map((v) => (
              <KgxButton
                id={'local-level-' + v}
                key={v}
                variant="plain"
                disabled={busy || !on}
                onPress={() => command('set_brightness', Math.round((v * 255) / 100))}
              >
                {v + '%'}
              </KgxButton>
            ))}
          </Row>
        </Stack>
      )}
      <KgxButton id="local-back" variant="plain" onPress={onBack}>
        Back to homes
      </KgxButton>
    </Stack>
  );
}
