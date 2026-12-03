/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
export class HubCredentialSaveError extends Error {
  constructor(revoked: boolean) {
    super(
      revoked
        ? 'The Hub session could not be saved in the system credential store.'
        : 'The Hub session could not be saved or closed. Revoke it on the Hub before pairing again.',
    );
  }
}
