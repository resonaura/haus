/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { createRoot } from 'react-dom/client';
import { createPortal } from 'react-dom';
import { HausUiProvider } from '@haus/ui/primitives';
import { ReconnectFixture, reconnectFixture } from './reconnect-fixture.js';
declare global {
  interface Window {
    reconnectFixture: typeof reconnectFixture;
  }
}
window.reconnectFixture = reconnectFixture;
const root = document.getElementById('root');
if (!root) throw Error('Reconnect fixture root missing');
createRoot(root).render(
  <HausUiProvider
    mode="dark"
    portal={(node) => createPortal(node, document.fullscreenElement ?? document.body)}
  >
    <ReconnectFixture />
  </HausUiProvider>,
);
