/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useEffect, useRef, useState } from 'react';
import type { CameraTalkPort, CameraTalkSession } from '../../controls/camera/talk.js';
import { Box, HausSpinner, Pressable, Row, Text } from '../../primitives/index.js';
import { corners, px, rgba } from '../../ir/geometry.js';
import { SolidMaterial } from '../../ir/materials.js';
import { cameraGlass } from './surfaces.js';
import { UiIcon } from '../icon.js';

export function CameraTalkControl({
  port,
  available,
  unavailableReason = 'Talkback is unavailable for this camera.',
}: {
  readonly port?: CameraTalkPort;
  readonly available: boolean;
  readonly unavailableReason?: string;
}) {
  const [state, setState] = useState<'idle' | 'connecting' | 'speaking'>('idle');
  const [error, setError] = useState('');
  const [level, setLevel] = useState(0);
  const active = useRef<{ abort: AbortController; session?: CameraTalkSession } | undefined>(
    undefined,
  );
  const stop = () => {
    const current = active.current;
    active.current = undefined;
    current?.abort.abort();
    current?.session?.stop();
    setState('idle');
    setLevel(0);
  };
  useEffect(() => {
    setState('idle');
    setLevel(0);
    return () => {
      active.current?.abort.abort();
      active.current?.session?.stop();
      active.current = undefined;
    };
  }, [port]);
  useEffect(() => {
    if (!available) stop();
  }, [available]);
  useEffect(() => {
    if (state === 'idle') return;
    const timeout = setTimeout(stop, 54000);
    const meter = setInterval(() => setLevel(active.current?.session?.level() ?? 0), 50);
    return () => {
      clearTimeout(timeout);
      clearInterval(meter);
    };
  }, [state]);
  const start = async () => {
    if (active.current) return;
    if (!available || !port) {
      setError(unavailableReason);
      return;
    }
    const current = {
      abort: new AbortController(),
      session: undefined as CameraTalkSession | undefined,
    };
    active.current = current;
    setState('connecting');
    setError('');
    try {
      const session = await port.open(current.abort.signal);
      if (active.current !== current) {
        session.stop();
        return;
      }
      current.session = session;
      setState('speaking');
      await session.closed;
    } catch (reason) {
      if (active.current === current && !current.abort.signal.aborted)
        setError(reason instanceof Error ? reason.message : 'Talkback could not start.');
    } finally {
      if (active.current === current) stop();
    }
  };
  return (
    <Box style={{ layout: { position: 'relative' } }}>
      <Pressable
        id="camera-talk"
        ariaLabel={
          state === 'speaking'
            ? 'Stop talking'
            : state === 'connecting'
              ? 'Cancel talkback connection'
              : 'Talk through camera'
        }
        ariaPressed={state === 'speaking'}
        onActivate={() => (state === 'idle' ? void start() : stop())}
        style={{
          layout: { width: px(32), height: px(32), justifyContent: 'center', alignItems: 'center' },
          corners: corners(12),
          material: new SolidMaterial(rgba(255, 255, 255, state === 'speaking' ? 0.18 : 0)),
          states: {
            hover: { material: new SolidMaterial(rgba(255, 255, 255, 0.12)) },
            pressed: { transform: { scale: 0.95 } },
          },
        }}
      >
        {state === 'connecting' ? (
          <HausSpinner size={16} label="Connecting talkback" />
        ) : state === 'speaking' ? (
          <Row align="center" gapPx={2} ariaHidden style={{ pointerEvents: 'none' }}>
            {[0.5, 0.8, 1, 0.8, 0.5].map((weight, index) => (
              <Box
                key={index}
                style={{
                  layout: { width: px(2), height: px(3 + 15 * Math.min(1, level) * weight) },
                  corners: corners(2),
                  material: new SolidMaterial(rgba(255, 255, 255, 1)),
                  transitionMs: 60,
                }}
              />
            ))}
          </Row>
        ) : (
          <UiIcon name={available && port ? 'mic' : 'mic-off'} size={17} color="#ffffff" />
        )}
      </Pressable>
      {error && (
        <Box
          role="alert"
          style={{
            layout: {
              position: 'absolute',
              inset: { top: px(40), right: px(0) },
              width: px(240),
              padding: { top: px(10), bottom: px(10), left: px(12), right: px(12) },
            },
            corners: corners(12),
            material: cameraGlass(0.74, 18),
          }}
        >
          <Text size={11} style={{ typography: { color: rgba(255, 255, 255, 0.94) } }}>
            {error}
          </Text>
        </Box>
      )}
    </Box>
  );
}
