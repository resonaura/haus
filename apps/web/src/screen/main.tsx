/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import './polyfill.js';
import ReactDOM from 'react-dom/client';
import { cameFromPackage } from './address.js';
import { HubScreen } from './hub.js';
import { startInput } from './input/index.js';
import { Launcher } from './launcher.js';
import { screenPlatform } from './platform.js';
import '../styles/app.scss';

const root = document.getElementById('root');
if (root) {
  const platform = screenPlatform(navigator.userAgent);
  const input = startInput(platform);
  const packaged = !/^https?:$/.test(window.location.protocol);
  // Behind a page of the hub is the package, and it asks before it closes the app.
  if (!packaged && cameFromPackage(window.location.search))
    input.onLeave(() => window.history.back());
  ReactDOM.createRoot(root).render(
    packaged ? (
      <Launcher platform={platform} input={input} />
    ) : (
      <HubScreen platform={platform} input={input} />
    ),
  );
}
