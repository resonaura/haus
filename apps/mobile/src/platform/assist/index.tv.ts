/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { AssistDevice } from '@haus/client/assist';

/** A TV belongs to the room and not to a person who could agree to this. */
export const assistDevice = (_hubUrl: () => string | undefined): AssistDevice | undefined =>
  undefined;
