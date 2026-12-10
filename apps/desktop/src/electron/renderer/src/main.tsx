/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

// Sets Haus's Touch Bar identity before anything else reads it.
import '../../../platform/touchbar.js';
import React from 'react';
import ReactDOM from 'react-dom/client';
import { failureReport } from '@kgx/host-electron/shared';
import { ElectronApp } from './app.js';
import './styles/vendor.css';
import './styles/app.scss';

window.addEventListener('error', (event) => {
  void window.hausElectron
    ?.reportFailure(failureReport('render', event.error ?? event.message))
    .catch(() => undefined);
});

window.addEventListener('unhandledrejection', (event) => {
  void window.hausElectron
    ?.reportFailure(failureReport('render', event.reason))
    .catch(() => undefined);
});

const root = document.getElementById('root');
if (root) {
  ReactDOM.createRoot(root).render(
    <React.StrictMode>
      <ElectronApp />
    </React.StrictMode>,
  );
}
