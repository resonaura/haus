/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { missing, type NvrCameraSessionsHost, type SessionEntry } from './types.js';

/** Keep a cleanup intent until the exact node acknowledges it, including late registrations. */
export function releaseEntry(host: NvrCameraSessionsHost, entry: SessionEntry): Promise<void> {
  const key = `${entry.node.id}:${entry.id}:${entry.owner}`;
  const existing = host.releases.get(key);
  if (existing) return existing;
  const ownerKey = `${entry.cameraId}:${entry.owner}`;
  if (!host.retiring.has(key))
    host.revisions.set(ownerKey, (host.revisions.get(ownerKey) ?? 0) + 1);
  host.retiring.set(key, entry);
  const job = (async () => {
    try {
      const response = await host.request(entry.node, `/v1/cameras/sessions/${entry.id}`, {
        method: 'DELETE',
        data: { owner: entry.owner },
        timeout: 5000,
      });
      try {
        if (!response.ok) throw missing('camera_session_release_unconfirmed');
      } finally {
        await response.body?.cancel();
      }
      const current = host.entries.get(ownerKey);
      if (current?.id === entry.id && current.node.id === entry.node.id)
        host.entries.delete(ownerKey);
      host.retiring.delete(key);
    } catch {
      throw missing('camera_session_release_unconfirmed');
    }
  })().finally(() => host.releases.delete(key));
  host.releases.set(key, job);
  return job;
}

export async function releaseSession(
  host: NvrCameraSessionsHost,
  cameraId: string,
  owner: string,
): Promise<void> {
  const key = `${cameraId}:${owner}`;
  const scope = host.closingScopes.get(key) ?? { cameraId, owner, sources: new Set<string>() };
  host.closingScopes.set(key, scope);
  const initial = host.entries.get(key);
  if (initial?.peerSource) scope.sources.add(initial.peerSource);
  host.revisions.set(key, (host.revisions.get(key) ?? 0) + 1);
  for (const viewer of host.viewers.values())
    if (viewer.cameraId === cameraId && viewer.owner === owner)
      await host.closeViewer(cameraId, owner, viewer.viewerId);
  const pending = host.pending.get(key);
  // A late success must clean its remote owner before this release can acknowledge completion.
  if (pending) await Promise.allSettled([pending]);
  const entry = host.entries.get(key);
  const entries = new Set([
    ...(entry ? [entry] : []),
    ...[...host.retiring.values()].filter(
      (item) => item.cameraId === cameraId && item.owner === owner,
    ),
  ]);
  for (const item of entries) if (item.peerSource) scope.sources.add(item.peerSource);
  await Promise.all([...entries].map((item) => host.releaseEntry(item)));
  await Promise.all([...scope.sources].map((source) => host.release(cameraId, source)));
  host.closingScopes.delete(key);
}
