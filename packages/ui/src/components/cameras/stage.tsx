/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { insets, pct, rgba } from '../../ir/geometry.js';
import {
  Box,
  HausButton,
  HausSpinner,
  Stack,
  Text,
  useHausDialogAnimating,
  useHausUi,
} from '../../primitives/index.js';
import type { UiStyleSpec } from '../../ir/node.js';
import type { HostDataAttrs } from '../../renderers/host.js';
import { CameraStill } from './still.js';

export function CameraLoading({
  label = 'Connecting to your camera…',
}: {
  readonly label?: string;
}) {
  return (
    <Stack
      align="center"
      gapPx={10}
      role="status"
      ariaLive="polite"
      style={{
        layout: {
          position: 'absolute',
          inset: insets(0),
          alignItems: 'center',
          justifyContent: 'center',
        },
        pointerEvents: 'none',
      }}
    >
      <HausSpinner label={label} />
      <Text size={12} style={{ typography: { color: rgba(255, 255, 255, 0.84) } }}>
        {label}
      </Text>
    </Stack>
  );
}

export function CameraPlaybackError({
  message,
  onRetry,
}: {
  readonly message: string;
  readonly onRetry: () => void;
}) {
  return (
    <Stack
      align="center"
      gapPx={12}
      role="alert"
      style={{
        layout: {
          position: 'absolute',
          inset: insets(0),
          justifyContent: 'center',
          padding: insets(24),
        },
      }}
    >
      <Text size={12} style={{ typography: { color: rgba(255, 255, 255, 0.96) } }}>
        {message}
      </Text>
      <HausButton variant="plain" onPress={onRetry}>
        Retry
      </HausButton>
    </Stack>
  );
}

/** Stable snapshot beneath startup/recovery, then an eased reveal of the decoded picture. */
export function CameraMediaStage({
  children,
  foreground,
  poster,
  ready,
  loading,
  loadingLabel,
  retainFrame = false,
  fill = false,
  ambilight = false,
  className,
  style,
  dataAttrs,
  onPosterLoad,
}: {
  readonly children?: ReactNode;
  readonly foreground?: ReactNode;
  readonly poster?: string | null;
  readonly ready: boolean;
  readonly loading?: boolean;
  readonly loadingLabel?: string;
  readonly retainFrame?: boolean;
  readonly fill?: boolean;
  readonly ambilight?: boolean;
  readonly className?: string;
  readonly style?: UiStyleSpec;
  readonly dataAttrs?: HostDataAttrs;
  readonly onPosterLoad?: () => void;
}) {
  const { viewport } = useHausUi();
  const dialogAnimating = useHausDialogAnimating();
  const presented = useRef(false);
  useLayoutEffect(() => {
    if (ready) presented.current = true;
  }, [ready]);
  const covered = !ready && !(retainFrame && presented.current);
  return (
    <Box
      className={className}
      dataAttrs={dataAttrs}
      ariaBusy={loading}
      style={
        style ?? {
          layout: { position: 'relative', width: pct(100), height: pct(100), overflow: 'hidden' },
        }
      }
    >
      <Box
        id="camera-stage-picture"
        motion={{
          initial: false,
          animate: { blur: loading && !dialogAnimating ? 12 : 0 },
          durationMs: viewport.reducedMotion ? 0 : 180,
        }}
        style={{
          layout: { position: 'absolute', inset: insets(0), width: pct(100), height: pct(100) },
        }}
      >
        {children}
        {poster && (
          <Box
            ariaHidden
            motion={{
              initial: false,
              animate: { opacity: covered ? 1 : 0 },
              durationMs: viewport.reducedMotion ? 0 : 220,
              ease: 'easeOut',
            }}
            style={{
              layout: {
                position: 'absolute',
                inset: insets(0),
                width: pct(100),
                height: pct(100),
                overflow: 'hidden',
              },
              pointerEvents: 'none',
            }}
          >
            <CameraStill
              id="camera-stage-snapshot"
              src={poster}
              alt="Camera snapshot"
              fill={fill}
              ambilight={ambilight}
              onLoad={onPosterLoad}
              contrastActive={covered}
            />
          </Box>
        )}
      </Box>
      {foreground}
      {loading && (
        <Box
          motion={{
            initial: { opacity: 0 },
            animate: { opacity: 1 },
            delayMs: 180,
            durationMs: viewport.reducedMotion ? 0 : 140,
          }}
          style={{ layout: { position: 'absolute', inset: insets(0) }, pointerEvents: 'none' }}
        >
          <CameraLoading label={loadingLabel} />
        </Box>
      )}
    </Box>
  );
}
