/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { Suspense, type ReactNode } from 'react';
import { px } from '../ir/geometry.js';
import { HausSpinner, Row, Text } from '../primitives/index.js';

export function FeatureLoading({ overlay = false }: { overlay?: boolean }) {
  return (
    <Row
      align="center"
      gapPx={8}
      className={`feature-loading${overlay ? ' is-overlay' : ''}`}
      role="status"
      ariaLive="polite"
      style={{ layout: { gap: px(8), alignItems: 'center' } }}
    >
      <HausSpinner size="sm" label="Loading" />
      <Text>Loading…</Text>
    </Row>
  );
}
export function Deferred({
  children,
  overlay = false,
}: {
  children: ReactNode;
  overlay?: boolean;
}) {
  return <Suspense fallback={<FeatureLoading overlay={overlay} />}>{children}</Suspense>;
}
