/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { useEffect, useRef, useState } from 'react';
import { KgxButton, Stack, Text } from '@kgx/ui';
import { isCapabilityLocal, parseCapabilityManifest } from '@haus/core/capabilities';
import { isRecord } from '@haus/core/record';
import { Dialog } from '../dialog.js';
import { OnboardingField } from '../onboarding/parts.js';

type SetupRequest = (
  method: 'GET' | 'POST',
  path: string,
  data?: Record<string, unknown>,
) => Promise<unknown>;
type Mode = 'wled' | 'shelly_gen1' | 'shelly_gen2' | 'hap' | 'matter';
const titles = {
  wled: 'WLED',
  shelly_gen1: 'Shelly Gen 1',
  shelly_gen2: 'Shelly Gen 2',
  hap: 'HomeKit over IP',
  matter: 'Matter on this network',
};

/** A pending prompt is only an invalidation. Always read the authoritative peer and request ID. */
export function EmbeddedDeviceDialog({
  request,
  onClose,
  onSaved,
}: {
  request: SetupRequest;
  onClose: () => void;
  onSaved?: () => void;
}) {
  const client = useRef(request);
  client.current = request;
  const [modes, setModes] = useState<Mode[]>([]);
  const [mode, select] = useState<Mode>();
  const [host, setHost] = useState('');
  const [port, setPort] = useState('');
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [pending, prompt] = useState<Record<string, unknown>>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const alive = useRef(true);
  const receive = (value: unknown) => {
    if (
      !isRecord(value) ||
      !Number.isSafeInteger(value.requestId) ||
      (value.protocol !== 'matter' && value.protocol !== 'hap')
    )
      throw new Error('invalid_pairing_request');
    select(value.protocol);
    prompt(value);
  };
  useEffect(() => {
    alive.current = true;
    let current = true;
    void (async () => {
      const caps = parseCapabilityManifest(await client.current('GET', 'capabilities'));
      if (!caps || !isCapabilityLocal(caps, 'device.commissioning')) throw new Error('unavailable');
      const active = await client.current('GET', 'commissioning/requests');
      if (!current) return;
      const available: Mode[] = [];
      if (isCapabilityLocal(caps, 'integration.native'))
        available.push('wled', 'shelly_gen1', 'shelly_gen2');
      if (isCapabilityLocal(caps, 'protocol.homekit.ip')) available.push('hap');
      if (isCapabilityLocal(caps, 'protocol.matter.controller')) available.push('matter');
      if (isRecord(active) && Array.isArray(active.requests) && active.requests.length)
        receive(active.requests[0]);
      setModes(available);
    })().catch(() => {
      if (current) setError('Commissioning requires an available Hub and administrator access.');
    });
    return () => {
      current = false;
      alive.current = false;
    };
  }, []);
  const submit = async () => {
    if (!mode || sending.current || !modes.includes(mode)) return;
    const numeric = Number(port);
    const matter = mode === 'matter';
    const secure = matter || mode === 'hap';
    const digits = code.replace(/[\s-]/g, '');
    if (pending && !/^\d{8}$/.test(digits))
      return setError('Enter the eight digits from the accessory.');
    if (
      !pending &&
      (!host.trim() ||
        !Number.isSafeInteger(numeric) ||
        !port.trim() ||
        numeric < (matter ? 0 : 1) ||
        numeric > (matter ? 4095 : 65535) ||
        (matter && (!Number.isSafeInteger(Number(host)) || Number(host) < 1)))
    )
      return setError('Check the address and number.');
    setError('');
    setBusy(true);
    sending.current = true;
    setCode('');
    try {
      const peer = matter
        ? {
            nodeId: pending?.nodeId ?? Number(host),
            discriminator: pending?.discriminator ?? numeric,
          }
        : {
            host: pending?.host ?? host.trim(),
            port: pending?.port ?? numeric,
            ...(pending ? { homekitCategory: pending.homekitCategory } : {}),
          };
      const result = await request('POST', secure ? 'commissioning/' + mode : 'devices', {
        ...peer,
        ...(name.trim() ? { name: name.trim() } : {}),
        ...(!secure ? { protocol: mode, stableId: mode + '-' + host.trim() + '-' + numeric } : {}),
        ...(pending
          ? {
              requestId: pending.requestId,
              ...(matter
                ? { setupPin: Number(digits) }
                : {
                    setupCode:
                      digits.slice(0, 3) + '-' + digits.slice(3, 5) + '-' + digits.slice(5),
                  }),
            }
          : {}),
      });
      if (!alive.current) return;
      if (!pending && secure && isRecord(result) && result.status === 'code_required') {
        receive({ ...peer, protocol: mode, requestId: result.requestId, homekitCategory: -1 });
        return;
      }
      if (!isRecord(result) || !(secure ? result.commissioned : result.admitted))
        throw new Error('unconfirmed');
      onSaved?.();
      onClose();
    } catch {
      if (alive.current)
        setError(
          'Setup could not be confirmed. Check the device list and pending requests before retrying.',
        );
    } finally {
      sending.current = false;
      if (alive.current) setBusy(false);
    }
  };
  const field = (
    id: string,
    label: string,
    value: string,
    onChange: (value: string) => void,
    placeholder: string,
  ) => (
    <OnboardingField
      id={'device-' + id}
      icon="globe"
      label={label}
      value={value}
      onChange={onChange}
      onSubmit={() => void submit()}
      disabled={busy}
      placeholder={placeholder}
      maxLength={31}
    />
  );
  return (
    <Dialog title="Add device" onClose={onClose}>
      <Stack gapPx={12}>
        {!mode &&
          modes.map((choice) => (
            <KgxButton
              key={choice}
              id={'add-' + choice}
              onPress={() => {
                setPort(choice === 'matter' || choice === 'hap' ? '' : '80');
                select(choice);
              }}
            >
              {titles[choice]}
            </KgxButton>
          ))}
        {mode && (
          <>
            <Text>{titles[mode]}</Text>
            {pending ? (
              <>
                <Text>
                  {mode === 'matter'
                    ? 'Node ' + pending.nodeId + ' · discriminator ' + pending.discriminator
                    : String(pending.host) + ' · port ' + pending.port}
                </Text>
                {field('code', 'Accessory setup code', code, setCode, '8 digits')}
              </>
            ) : (
              <>
                {field(
                  'address',
                  mode === 'matter' ? 'Node ID' : 'Local IPv4 address',
                  host,
                  setHost,
                  mode === 'matter' ? 'Unique node number' : '192.168.1.10',
                )}
                {field(
                  'port',
                  mode === 'matter' ? 'Discriminator' : 'Port',
                  port,
                  setPort,
                  mode === 'matter' ? '0–4095' : 'TCP port',
                )}
              </>
            )}
            {field('name', 'Name', name, setName, 'Optional')}
            {modes.includes(mode) ? (
              <KgxButton id="add-device-confirm" disabled={busy} onPress={() => void submit()}>
                {busy ? 'Connecting…' : pending ? 'Pair' : 'Continue'}
              </KgxButton>
            ) : (
              <Text>This controller is temporarily unavailable.</Text>
            )}
          </>
        )}
        {error && <Text>{error}</Text>}
      </Stack>
    </Dialog>
  );
}
