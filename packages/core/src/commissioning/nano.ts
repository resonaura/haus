/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { ParsedSetupCode } from './types.js';

// Unpadded base64url of 16 bytes. Four unused bits in the final character must be zero.
// Phase 76 §25: Haus Nano uses SoftAP/LAN QR onboarding (no BLE); Mini retains optional BLE QR.
const qr =
  /^HAUSNANO:v1;id=([0-9a-f]{16});(ap|ble)=(HN-[A-Z0-9]{4});pop=([A-Za-z0-9_-]{21}[AQgw]);fp=([0-9a-f]{8});t=(softap|lan|ble)$/;

export function parseNanoQr(value: string): ParsedSetupCode {
  const match = qr.exec(value);
  if (!match) throw new Error('Invalid Haus Nano QR code');
  const [, deviceId, nameKey, endpointName, , fingerprintHint, transport] = match;
  if (nameKey === 'ble' && transport !== 'ble') throw new Error('Invalid Haus Nano QR code');
  if (nameKey === 'ap' && transport === 'ble') throw new Error('Invalid Haus Nano QR code');
  let secret = match[4];
  // Keep the proof out of snapshots and JSON, including before redactSetupCode().
  return {
    kind: 'nano-qr',
    protocol: 'haus-nano',
    raw: '',
    nano: {
      deviceId,
      transport: transport as 'softap' | 'lan' | 'ble',
      ...(nameKey === 'ap' ? { softapSsid: endpointName } : { bleName: endpointName }),
      fingerprintHint,
      takeProof() {
        if (!secret) throw new Error('Proof already consumed');
        const proof = secret;
        secret = '';
        return proof;
      },
    },
  };
}

export type NanoButtonAction =
  'open-ble' | 'open-softap' | 'wifi-reset' | 'confirm-erase' | 'recovery';

// Evaluate once on release. A long hold never executes a shorter gesture on the way.
// Nano devices have no Bluetooth (supportsBle=false), so unclaimed short press opens SoftAP.
export function nanoButtonAction(input: {
  boot: boolean;
  claimed: boolean;
  clicks: number;
  heldMs: number;
  supportsBle?: boolean;
}): NanoButtonAction | undefined {
  const { heldMs, clicks, boot, claimed, supportsBle = false } = input;
  if (!Number.isSafeInteger(heldMs) || heldMs < 50) return;
  if (boot) return clicks === 1 && heldMs >= 5000 ? 'recovery' : undefined;
  if (clicks === 3 && heldMs < 1000 && !claimed) return 'open-softap';
  if (clicks !== 1) return;
  if (heldMs >= 12000) return 'confirm-erase';
  if (heldMs >= 5000 && heldMs < 8000 && claimed) return 'wifi-reset';
  if (heldMs < 1000 && !claimed) return supportsBle ? 'open-ble' : 'open-softap';
}
