/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { requireOptionalNativeModule } from 'expo';
import type { WristRadio } from '@haus/client/wrist';
import { createWristRadio, type NativeWrist } from './radio';

/** The watch that is paired with this phone. A tablet and a build without the module have none. */
export function wristRadio(): WristRadio | undefined {
  const native = requireOptionalNativeModule<NativeWrist>('HausWrist');
  return native?.supported ? createWristRadio(native) : undefined;
}
