/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { captureMicrophone } from '@haus/media/audio';
import type { MediaRuntime } from '@haus/media/pipeline';
import type { CameraTalkPort } from '@haus/ui/controls';
import type { HausHelper } from '../../main/helper.js';

type TalkViewer = Pick<HausHelper, 'clear'> &
  Partial<Pick<HausHelper, 'startTalk' | 'writeTalk' | 'stopTalk'>>;

export function nativeTalkPort(
  runtime: MediaRuntime,
  createViewer: () => TalkViewer,
  cameraId: string,
  isActive: () => boolean,
): CameraTalkPort {
  return {
    async open(signal) {
      signal.throwIfAborted();
      if (!/^camera\.[a-z0-9_]+$/.test(cameraId)) throw new Error('Invalid camera.');
      if (!isActive()) throw new Error('Activate the camera window to use the microphone.');
      const viewer = createViewer();
      if (!viewer.startTalk || !viewer.writeTalk || !viewer.stopTalk) {
        viewer.clear();
        throw new Error('Update the native client to enable talkback.');
      }
      const local = new AbortController(),
        scope = AbortSignal.any([signal, local.signal]);
      let level = 0;
      const stop = () => {
        local.abort();
        viewer.stopTalk?.();
      };
      const focus = setInterval(() => {
        try {
          if (!isActive()) stop();
        } catch {
          stop();
        }
      }, 100);
      const ready = viewer.startTalk(cameraId);
      const upload = (async () => {
        for await (const chunk of captureMicrophone(runtime, {
          signal: scope,
          onLevel: (value) => {
            level = value;
          },
        }))
          await viewer.writeTalk?.(chunk);
      })();
      const closed = (async () => {
        try {
          await Promise.all([ready, upload]);
        } catch (error) {
          const cancelled = scope.aborted;
          stop();
          await Promise.allSettled([ready, upload]);
          if (!cancelled) throw error;
        } finally {
          clearInterval(focus);
          stop();
          viewer.clear();
        }
      })();
      void closed.catch(() => undefined);
      signal.addEventListener('abort', stop, { once: true });
      void closed.finally(() => signal.removeEventListener('abort', stop)).catch(() => undefined);
      // Upload begins immediately, but the control stays connecting until the Hub accepts it.
      try {
        await Promise.race([
          ready,
          closed.then(() => {
            throw new Error('Talkback was interrupted.');
          }),
        ]);
        scope.throwIfAborted();
        return { closed, stop, level: () => level };
      } catch (error) {
        stop();
        // A rejected open is also a cleanup barrier for the capture process and upload.
        await Promise.allSettled([closed]);
        throw error;
      }
    },
  };
}
