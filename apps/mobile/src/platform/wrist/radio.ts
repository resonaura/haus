/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { WristRadio } from '@haus/client/wrist';
import type { WristAnswer, WristWatch } from '@haus/core/wrist';

interface WristRequestEvent {
  readonly id: string;
  readonly body: string;
  /** How long it waited in the phone, in milliseconds: the system may have had to start the app. */
  readonly waited: number;
}

/** `modules/haus-wrist`: WatchConnectivity on iOS, the Data Layer on Android. Text goes over it. */
export interface NativeWrist {
  readonly supported: boolean;
  watch(): WristWatch | null;
  /** The newest picture, kept for the watch until there is a newer one. Empty for no home. */
  push(glance: string): void;
  answer(id: string, body: string): void;
  invite(invitation: string): Promise<boolean>;
  /** Requests that came before anybody listened are said again now. */
  listen(): void;
  addListener(event: 'request', fn: (event: WristRequestEvent) => void): { remove(): void };
  addListener(event: 'watch', fn: () => void): { remove(): void };
}

const read = (body: string): unknown => {
  try {
    return JSON.parse(body);
  } catch {
    return undefined;
  }
};

export function createWristRadio(native: NativeWrist): WristRadio {
  return {
    watch: () => native.watch() ?? undefined,
    onWatch(changed) {
      const subscription = native.addListener('watch', changed);
      return () => subscription.remove();
    },
    push: (glance) => native.push(glance ? JSON.stringify(glance) : ''),
    onRequest(answer) {
      const subscription = native.addListener('request', ({ id, body, waited }) => {
        // The watch hears something in any case, or it would wait for nothing.
        void answer(read(body), waited)
          .catch((): WristAnswer => ({}))
          .then((said) => native.answer(id, JSON.stringify(said)));
      });
      native.listen();
      return () => subscription.remove();
    },
    invite: (invitation) => native.invite(JSON.stringify(invitation)),
  };
}
