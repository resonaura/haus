/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import QRCode from 'qrcode';
import { parseInvitation } from '@haus/core/pairing';

export interface HomeKitQrSvg {
  readonly size: number;
  readonly path: string;
}

/** Encodes any bounded URL/URI (such as calibration HTTPS or `haus://` deep links) into an SVG path matrix. */
export function encodeQrPayload(payload: string | undefined): HomeKitQrSvg | undefined {
  if (!payload || payload.length > 4096) return undefined;
  const { modules } = QRCode.create(payload, { errorCorrectionLevel: 'M' });
  const parts: string[] = [];
  for (let row = 0; row < modules.size; row++) {
    for (let column = 0; column < modules.size; column++) {
      if (modules.get(row, column)) {
        parts.push(`M${column + 4} ${row + 4}h1v1h-1z`);
      }
    }
  }
  return { size: modules.size + 8, path: parts.join('') };
}

/** Encodes a validated Apple Home `X-HM://...` setup URI into a crisp SVG path matrix. */
/** What a settings page shows to another device: a bridge for Apple Home, or a way into the home. */
export const encodeSetupQr = (link: string | undefined): HomeKitQrSvg | undefined =>
  link && parseInvitation(link) ? encodeQrPayload(link) : encodeHomeKitQr(link);

export function encodeHomeKitQr(setupUri: string | undefined): HomeKitQrSvg | undefined {
  if (!setupUri || !/^X-HM:\/\/[0-9A-Z]{13}$/.test(setupUri)) return undefined;
  return encodeQrPayload(setupUri);
}
