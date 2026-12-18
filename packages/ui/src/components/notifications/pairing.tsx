/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useEffect, useState } from 'react';
import { colorToken, corners, insets, pct, px } from '@kgx/ir';
import { SolidMaterial } from '@kgx/ir';
import { Box, KgxButton, Row, Stack, Text } from '@kgx/ui';
import { Dialog } from '../dialog.js';
import { UiIcon } from '../icon.js';

export interface PortablePairingRequest {
  readonly sessionId: string;
  readonly challengeCode: string;
  readonly approved?: boolean;
  readonly expiresAt?: string;
}

function formatCode(raw: string): string {
  const clean = raw.trim();
  return clean.length === 8 ? `${clean.slice(0, 4)} - ${clean.slice(4)}` : clean;
}

export function PortablePairingRequestDialog({
  request,
  onCopy,
  onApprove,
  onDismiss,
}: {
  readonly request: PortablePairingRequest;
  readonly onCopy?: (code: string) => Promise<boolean> | boolean;
  readonly onApprove?: (sessionId: string) => void;
  readonly onDismiss: (sessionId: string) => void;
}) {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);

  const handleCopy = async () => {
    const code = request.challengeCode.trim();
    if (!onCopy) return;
    try {
      const ok = await onCopy(code);
      if (ok) setCopied(true);
    } catch {
      /* Clipboard write failure is non-fatal; the user can type the code directly. */
    }
  };

  return (
    <Dialog title="New device wants to pair" onClose={() => onDismiss(request.sessionId)}>
      <Stack align="center" gapPx={14} style={{ layout: { width: pct(100) } }}>
        <Row
          align="center"
          justify="center"
          gapPx={8}
          style={{
            layout: { padding: insets(12, 16) },
            material: new SolidMaterial(colorToken('soft')),
            corners: corners(18),
          }}
        >
          <UiIcon name="shield-check" size={30} />
          <UiIcon name="key-round" size={20} />
        </Row>
        {request.approved === false ? (
          <>
            <Text tone="muted" size={13}>
              Only approve if you just started pairing another device. Members can control this
              home.
            </Text>
            {onApprove && (
              <KgxButton id="pairing-approve" onPress={() => onApprove(request.sessionId)}>
                Approve as member
              </KgxButton>
            )}
          </>
        ) : (
          <>
            <Text tone="muted" size={13}>
              A new device is trying to connect to your Haus Hub. Enter this code on the new device
              to approve the connection.
            </Text>
            <Stack
              align="center"
              gapPx={10}
              style={{
                layout: { width: pct(100), padding: insets(16) },
                material: new SolidMaterial(colorToken('surface')),
                border: { width: 1, color: colorToken('border') },
                corners: corners(16),
              }}
            >
              <Text
                tone="muted"
                size={11}
                weight={600}
                style={{ typography: { letterSpacing: 1.1 } }}
              >
                ONE-TIME PAIRING CODE
              </Text>
              <Text
                mono
                size={28}
                weight={700}
                style={{ typography: { size: 28, letterSpacing: 3 } }}
              >
                {formatCode(request.challengeCode)}
              </Text>
              {onCopy && (
                <KgxButton
                  id="pairing-copy-code"
                  size="sm"
                  variant="plain"
                  onPress={() => void handleCopy()}
                >
                  <Row align="center" gapPx={6}>
                    <UiIcon name={copied ? 'check' : 'copy'} size={14} />
                    {copied ? 'Copied' : 'Copy code'}
                  </Row>
                </KgxButton>
              )}
            </Stack>
            <Text tone="muted" size={12}>
              Do not share this code with anyone outside your home.
            </Text>
          </>
        )}
        <Box style={{ layout: { width: pct(100), padding: insets(4, 0, 0, 0) } }}>
          <Row justify="end" style={{ layout: { width: pct(100), gap: px(8) } }}>
            <KgxButton
              id="pairing-dismiss"
              variant="plain"
              onPress={() => onDismiss(request.sessionId)}
            >
              Dismiss
            </KgxButton>
          </Row>
        </Box>
      </Stack>
    </Dialog>
  );
}
