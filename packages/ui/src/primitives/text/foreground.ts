/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { createContext } from 'react';
import type { ColorValue } from '../../ir/geometry.js';

export const ForegroundContext = createContext<ColorValue | undefined>(undefined);
