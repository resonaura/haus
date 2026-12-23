/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { ReactNode } from 'react';
import { KgxButton, Row, Text } from '@kgx/ui';
import { colorToken, corners, insets, pct, SolidMaterial } from '@kgx/ir';

export interface EditorAnswer {
  readonly id?: string;
  readonly label: string;
  readonly tone?: 'main' | 'danger' | 'plain';
  readonly disabled?: boolean;
  readonly onPress: () => void;
}

/** A question inside an editor that waits for an answer: discard, delete, whose version to keep. */
export function EditorQuestion({
  children,
  answers,
}: {
  readonly children: ReactNode;
  readonly answers: readonly EditorAnswer[];
}) {
  return (
    <Row
      role="alert"
      align="center"
      justify="between"
      gapPx={10}
      wrap
      style={{
        layout: { width: pct(100), padding: insets(12, 14) },
        material: new SolidMaterial(colorToken('surfaceSecondary')),
        border: { width: 1, color: colorToken('border') },
        corners: corners(12),
      }}
    >
      <Text size={12.5} style={{ layout: { flexShrink: 1 } }}>
        {children}
      </Text>
      <Row gapPx={8} wrap>
        {answers.map(({ id, label, tone = 'plain', disabled, onPress }) => (
          <KgxButton
            key={label}
            id={id}
            variant={tone === 'plain' ? 'plain' : 'filled'}
            destructive={tone === 'danger'}
            size="sm"
            disabled={disabled}
            onPress={onPress}
          >
            <Text size={12}>{label}</Text>
          </KgxButton>
        ))}
      </Row>
    </Row>
  );
}
