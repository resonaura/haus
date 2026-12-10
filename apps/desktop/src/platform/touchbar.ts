/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { configureTouchBar } from '@kgx/touchbar';

// Haus's Touch Bar identity: its runtime directory, model title and Linux idle label. Every
// process that touches the Touch Bar imports this module first, so the identity is set before
// any controller or companion reads it.
configureTouchBar({
  namespace: 'haus',
  title: 'Haus',
  inactiveLabel: 'Switch to Haus for home controls',
});
