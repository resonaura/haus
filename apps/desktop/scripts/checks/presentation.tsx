/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { CameraMediaStage, CameraVideo, cameraStageMediaStyle } from '@haus/ui/components';
import { Box, HausUiProvider } from '@haus/ui/primitives';
import { px, rgba, SolidMaterial } from '@haus/ui/ir';

function Fixture() {
  const [fill, setFill] = useState(false),
    [loading, setLoading] = useState(false);
  const video = useRef<HTMLVideoElement | null>(null);
  const attach = useCallback((element: unknown) => {
    video.current = element instanceof HTMLVideoElement ? element : null;
  }, []);
  useEffect(() => {
    const element = video.current;
    if (!element) throw new Error('Fixture video was not mounted');
    const canvas = document.createElement('canvas');
    canvas.width = 90;
    canvas.height = 160;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Fixture canvas was unavailable');
    let blue = false;
    const draw = () => {
      context.fillStyle = blue ? 'blue' : 'red';
      context.fillRect(0, 0, canvas.width, canvas.height);
    };
    draw();
    const stream = canvas.captureStream(30);
    element.srcObject = stream;
    void element.play();
    const timer = setInterval(draw, 33);
    const message = ({ data }: MessageEvent<unknown>) => {
      if (!data || typeof data !== 'object') return;
      if ('fill' in data && typeof data.fill === 'boolean') setFill(data.fill);
      if ('loading' in data && typeof data.loading === 'boolean') setLoading(data.loading);
      if ('blue' in data && typeof data.blue === 'boolean') {
        blue = data.blue;
        draw();
      }
      if ('landscape' in data && data.landscape === true) {
        canvas.width = 160;
        canvas.height = 90;
        draw();
      }
    };
    window.addEventListener('message', message);
    return () => {
      clearInterval(timer);
      window.removeEventListener('message', message);
      stream.getTracks().forEach((track) => track.stop());
      element.srcObject = null;
    };
  }, []);
  return (
    <Box
      style={{
        layout: { position: 'relative', width: px(640), height: px(400) },
        material: new SolidMaterial(rgba(0, 0, 0, 1)),
      }}
    >
      <CameraMediaStage ready loading={loading} fill={fill} ambilight>
        <CameraVideo
          id="fixture-video"
          mode="live"
          videoRef={attach}
          fill={fill}
          ambilight
          muted
          style={cameraStageMediaStyle}
          onPlaying={() => {
            document.documentElement.dataset.fixtureReady = 'true';
          }}
        />
      </CameraMediaStage>
    </Box>
  );
}
const root = document.getElementById('root');
if (!root) throw new Error('Fixture root was unavailable');
createRoot(root).render(
  <HausUiProvider mode="dark">
    <Fixture />
  </HausUiProvider>,
);
