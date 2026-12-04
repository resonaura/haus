/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

type UpdateOwner = 'ha-core' | 'hacs';

export class UpdateMutationGate {
  private owner?: UpdateOwner;

  acquire(owner: UpdateOwner): () => void {
    if (this.owner) {
      throw Error(
        this.owner === 'ha-core' ? 'ha_runtime_update_in_progress' : 'hacs_update_in_progress',
      );
    }
    this.owner = owner;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.owner = undefined;
    };
  }
}
