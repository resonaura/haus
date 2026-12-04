/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */
import { createHash } from 'node:crypto';
import type { AirPlayReceiverCategory } from '@haus/core/media';

/**
 * Generates Apple Home AirPlay 2 speaker onboarding descriptor (HAP Category 34 Audio Receiver /
 * Category 26 Speaker — never a fake switch or lightbulb).
 */
export function buildAppleHomeAirPlayAccessoryDescriptor(input: {
  readonly hubId: string;
  readonly friendlyName: string;
  readonly deviceMacId: string;
  readonly category: AirPlayReceiverCategory;
  readonly ed25519PublicKeyHex: string;
  readonly setupCode?: string;
}): {
  readonly hapCategoryId: number;
  readonly accessoryId: string;
  readonly setupId: string;
  readonly setupCode: string;
  readonly advertisedTxt: Readonly<Record<string, string>>;
  readonly supportedCapabilities: {
    readonly appleHomeRoomAssignment: true;
    readonly nativeAirPlayPicker: true;
    readonly volumeControl: true;
    readonly siriTargetRequiresAppleDeviceVerification: true;
    readonly protectedFairPlayDrm: false;
  };
} {
  const hash = createHash('sha256').update(`haus-apple-home-speaker:${input.hubId}`).digest();
  const alphabet = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  let setupId = '';
  for (let i = 0; i < 4; i++) setupId += alphabet[hash[i]! % alphabet.length];
  const hapCategoryId = input.category === 'receiver' ? 34 : input.category === 'tv' ? 31 : 26;
  const setupCode = input.setupCode ?? '412-88-319';

  return {
    hapCategoryId,
    accessoryId: input.deviceMacId.toUpperCase(),
    setupId,
    setupCode,
    advertisedTxt: {
      'c#': '1',
      ff: '0',
      id: input.deviceMacId.toUpperCase(),
      md: input.friendlyName,
      pv: '1.1',
      's#': '1',
      sf: '1',
      ci: String(hapCategoryId),
      sh: createHash('sha512')
        .update(`${setupId}${input.deviceMacId.toUpperCase()}`)
        .digest('base64')
        .slice(0, 6),
    },
    supportedCapabilities: {
      appleHomeRoomAssignment: true,
      nativeAirPlayPicker: true,
      volumeControl: true,
      siriTargetRequiresAppleDeviceVerification: true,
      protectedFairPlayDrm: false,
    },
  };
}
