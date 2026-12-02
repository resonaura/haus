/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { ownerId } from '@haus/media/camera';
import type { CameraSessions } from './sessions.js';
import { viewerSessionId } from './viewer.js';

/** DELETE concerns one owner; an absent owner cannot affect the remaining producer. */
export async function releaseCameraLease(
  host: Pick<CameraSessions, 'sessions' | 'now' | 'engine' | 'remove' | 'recording'>,
  id: string,
  owner: string,
): Promise<void> {
  if (!ownerId(owner)) throw new Error('camera_session_not_found');
  const session = host.sessions.get(id);
  if (!session) return;
  if (!session.owners.has(owner)) {
    if (session.closing) throw new Error('camera_session_cleanup_failed');
    return;
  }
  if (session.closing) {
    await host.remove(session);
    return;
  }
  for (const [leaseOwner, until] of session.owners) {
    if (leaseOwner === owner || until > host.now()) continue;
    session.owners.delete(leaseOwner);
    for (const [viewerId, viewer] of host.engine.viewers)
      if (viewerSessionId(viewer) === id && viewer.owner === leaseOwner)
        host.engine.closeViewer(viewerId, leaseOwner);
  }
  const last = session.owners.size === 1 && !host.recording(session);
  // Retain the final identity if cleanup fails; only that owner can retry cleanup directly.
  for (const [viewerId, viewer] of host.engine.viewers)
    if (viewerSessionId(viewer) === id && viewer.owner === owner)
      host.engine.closeViewer(viewerId, owner);
  if (last) await host.remove(session);
  else session.owners.delete(owner);
}
