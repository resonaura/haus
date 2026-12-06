/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import type { HausNative } from '../../../../shared/native';

type SignalingApi = Pick<HausNative, 'helper'>;
export interface NodeViewerAnswer {
  answer: RTCSessionDescriptionInit;
  candidates?: RTCIceCandidateInit[];
}

export type NodeViewerFailureStage =
  | 'create-offer'
  | 'set-local-description'
  | 'signal-request'
  | 'helper-update-required'
  | 'camera-not-registered'
  | 'invalid-answer'
  | 'set-remote-description'
  | 'add-ice-candidate';

/** A safe stage label for diagnostics; never retain SDP or network error text. */
export class NodeViewerNegotiationError extends Error {
  constructor(readonly stage: NodeViewerFailureStage) {
    super(`Camera viewer negotiation failed at ${stage}.`);
    this.name = 'NodeViewerNegotiationError';
  }
}

async function atStage<T>(stage: NodeViewerFailureStage, operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : error && typeof error === 'object' && 'message' in error
          ? String(error.message)
          : '';
    if (stage === 'signal-request' && /helper_viewer_route_missing/i.test(message))
      throw new NodeViewerNegotiationError('helper-update-required');
    if (stage === 'signal-request' && /helper_camera_not_registered/i.test(message))
      throw new NodeViewerNegotiationError('camera-not-registered');
    throw new NodeViewerNegotiationError(stage);
  }
}

/** LAN candidates are gathered locally; HA/STUN never produces the media session. */
export function gatherViewerIce(peer: RTCPeerConnection, signal: AbortSignal, timeoutMs = 2500) {
  if (signal.aborted) return Promise.reject(new Error('Viewer closed.'));
  if (peer.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    let settleTimer: ReturnType<typeof setTimeout> | undefined;
    const finish = () => {
      clearTimeout(timer);
      if (settleTimer) clearTimeout(settleTimer);
      peer.removeEventListener('icegatheringstatechange', changed);
      peer.removeEventListener('icecandidate', onCandidate);
      signal.removeEventListener('abort', aborted);
      if (signal.aborted) reject(new Error('Viewer closed.'));
      else resolve();
    };
    const changed = () => {
      if (peer.iceGatheringState === 'complete') finish();
    };
    const onCandidate = (event: Event) => {
      const candidate = (event as RTCPeerConnectionIceEvent).candidate?.candidate;
      if (!candidate) {
        finish();
        return;
      }
      // Once a real LAN UDP host candidate arrives, settle briefly for sibling NICs
      // instead of blocking on virtual/mDNS interface timeouts.
      if (!settleTimer && /\budp\b/i.test(candidate) && /\btyp host\b/i.test(candidate)) {
        settleTimer = setTimeout(finish, Math.min(40, timeoutMs));
      }
    };
    const aborted = () => finish();
    const timer = setTimeout(finish, timeoutMs);
    peer.addEventListener('icegatheringstatechange', changed);
    peer.addEventListener('icecandidate', onCandidate);
    signal.addEventListener('abort', aborted, { once: true });
  });
}

export async function closeNodeViewer(api: SignalingApi, camera: string, viewerId: string) {
  await api
    .helper({
      method: 'POST',
      path: `/api/cameras/${camera}/viewer/close`,
      data: { viewerId },
    })
    .catch(() => {});
}

/** A late signaling response must release its remote consumer even after dismissal. */
export async function negotiateNodeViewer(
  api: SignalingApi,
  peer: RTCPeerConnection,
  camera: string,
  viewerId: string,
  signal: AbortSignal,
) {
  const offer = await atStage('create-offer', () => peer.createOffer());
  if (signal.aborted) return;
  await atStage('set-local-description', () => peer.setLocalDescription(offer));
  await gatherViewerIce(peer, signal);
  if (signal.aborted) return;
  const sdp = peer.localDescription?.sdp;
  if (!sdp) throw new Error('Camera negotiation did not produce an offer.');
  try {
    const result = await atStage('signal-request', () =>
      api.helper<NodeViewerAnswer>({
        method: 'POST',
        path: `/api/cameras/${camera}/viewer`,
        data: { viewerId, offer: sdp },
      }),
    );
    if (signal.aborted) {
      await closeNodeViewer(api, camera, viewerId);
      return;
    }
    if (
      result?.answer?.type !== 'answer' ||
      typeof result.answer.sdp !== 'string' ||
      !result.answer.sdp.startsWith('v=0') ||
      result.answer.sdp.length > 65536 ||
      (result.candidates !== undefined &&
        (!Array.isArray(result.candidates) || result.candidates.length > 32))
    )
      throw new NodeViewerNegotiationError('invalid-answer');
    await atStage('set-remote-description', () => peer.setRemoteDescription(result.answer));
    for (const candidate of result.candidates ?? []) {
      if (signal.aborted) return;
      await atStage('add-ice-candidate', () => peer.addIceCandidate(candidate));
    }
  } catch (error) {
    await closeNodeViewer(api, camera, viewerId);
    throw error;
  }
}
