/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import './styles/app.scss';

const description = document.getElementById('recovery-description');
const feedback = document.getElementById('recovery-feedback');
const reloadButton = document.getElementById('recovery-reload');
const restartButton = document.getElementById('recovery-restart');
const copyButton = document.getElementById('recovery-copy');
const closeButton = document.getElementById('recovery-close');

let diagnosticText = 'Haus recovery diagnostic unavailable.';

void window.hausElectron
  ?.getRecovery()
  .then((info) => {
    diagnosticText = info.diagnostic;
    if (feedback) feedback.textContent = info.diagnostic;
    if (info.restartRequired && description) {
      description.textContent =
        'Haus needs a quick restart to restore graphics and home services. Your home configuration is kept.';
    }
  })
  .catch(() => undefined);

reloadButton?.addEventListener('click', () => {
  if (window.hausElectron) void window.hausElectron.recoveryAction('reload');
  else window.location.reload();
});

restartButton?.addEventListener('click', () => {
  if (window.hausElectron) void window.hausElectron.recoveryAction('restart');
  else window.location.reload();
});

copyButton?.addEventListener('click', () => {
  if (window.hausElectron) {
    void window.hausElectron.recoveryAction('copy').then(() => {
      if (feedback) feedback.textContent = `Copied · ${diagnosticText}`;
    });
  } else if (navigator.clipboard) {
    void navigator.clipboard.writeText(diagnosticText).then(() => {
      if (feedback) feedback.textContent = `Copied · ${diagnosticText}`;
    });
  }
});

closeButton?.addEventListener('click', () => {
  if (window.hausElectron) void window.hausElectron.recoveryAction('close');
  else window.close();
});
