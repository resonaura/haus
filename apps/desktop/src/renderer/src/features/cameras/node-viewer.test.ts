/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { closeNodeViewer, gatherViewerIce, negotiateNodeViewer } from './node-viewer';
import type { HausNative } from '../../../../shared/native';
const camera = 'camera.fixture';
const viewer = '26c1f67d-9ce3-4099-8f1a-42c6826be001';
class Peer extends EventTarget {
  iceGatheringState = 'new';
  localDescription: { sdp: string } | null = null;
  createOffer = vi.fn(async () => ({
    type: 'offer',
    sdp: 'v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96',
  }));
  setLocalDescription = vi.fn(async (value: { sdp: string }) => {
    this.localDescription = value;
  });
  setRemoteDescription = vi.fn(async () => {});
  addIceCandidate = vi.fn(async () => {});
  complete() {
    this.iceGatheringState = 'complete';
    this.localDescription!.sdp += '\r\na=candidate:1 1 udp 1 192.0.2.1 9 typ host\r\n';
    this.dispatchEvent(new Event('icegatheringstatechange'));
  }
}
const rtc = (peer: Peer) => peer as unknown as RTCPeerConnection;
const api = (helper: ReturnType<typeof vi.fn>) => ({ helper }) as Pick<HausNative, 'helper'>;
async function microtasks() {
  for (let n = 0; n < 10; n++) await Promise.resolve();
}
afterEach(() => vi.useRealTimers());
describe('NVR viewer signaling', () => {
  it('sends a gathered offer only to the helper and applies the NVR answer/candidates', async () => {
    const peer = new Peer();
    const candidate = { candidate: 'candidate:2 1 udp 1 192.0.2.2 8555 typ host', sdpMid: '0' };
    const helper = vi.fn(async (_request: { data: { offer: string } }) => ({
      answer: { type: 'answer', sdp: 'v=0\r\n' },
      candidates: [candidate],
    }));
    const controller = new AbortController();
    const task = negotiateNodeViewer(api(helper), rtc(peer), camera, viewer, controller.signal);
    await microtasks();
    expect(helper).not.toHaveBeenCalled();
    peer.complete();
    await task;
    expect(helper).toHaveBeenCalledExactlyOnceWith({
      method: 'POST',
      path: `/api/cameras/${camera}/viewer`,
      data: { viewerId: viewer, offer: peer.localDescription!.sdp },
    });
    expect(helper.mock.calls[0][0].data.offer).toContain('typ host');
    expect(peer.setRemoteDescription).toHaveBeenCalledWith({ type: 'answer', sdp: 'v=0\r\n' });
    expect(peer.addIceCandidate).toHaveBeenCalledWith(candidate);
  });
  it('releases a viewer accepted after dismissal and never attaches its answer', async () => {
    const peer = new Peer();
    peer.iceGatheringState = 'complete';
    let resolve!: (value: unknown) => void;
    const helper = vi.fn((request: { path: string }) =>
      request.path.endsWith('/close')
        ? Promise.resolve({ closed: true })
        : new Promise((done) => {
            resolve = done;
          }),
    );
    const controller = new AbortController();
    const task = negotiateNodeViewer(api(helper), rtc(peer), camera, viewer, controller.signal);
    await microtasks();
    controller.abort();
    await closeNodeViewer(api(helper), camera, viewer);
    resolve({ answer: { type: 'answer', sdp: 'v=0\r\n' } });
    await task;
    expect(peer.setRemoteDescription).not.toHaveBeenCalled();
    expect(helper.mock.calls.filter(([request]) => request.path.endsWith('/close'))).toHaveLength(
      2,
    );
  });
  it('cleans up a rejected answer without leaving an orphan consumer', async () => {
    const peer = new Peer();
    peer.iceGatheringState = 'complete';
    peer.setRemoteDescription.mockRejectedValueOnce(new Error('decoder rejected SDP'));
    const helper = vi.fn(async () => ({ answer: { type: 'answer', sdp: 'v=0\r\n' } }));
    await expect(
      negotiateNodeViewer(api(helper), rtc(peer), camera, viewer, new AbortController().signal),
    ).rejects.toMatchObject({
      name: 'NodeViewerNegotiationError',
      stage: 'set-remote-description',
    });
    expect(helper).toHaveBeenLastCalledWith({
      method: 'POST',
      path: `/api/cameras/${camera}/viewer/close`,
      data: { viewerId: viewer },
    });
  });
  it('releases a possibly accepted remote viewer when the signaling response is lost', async () => {
    const peer = new Peer();
    peer.iceGatheringState = 'complete';
    const helper = vi.fn(async (request: { path: string }) => {
      if (!request.path.endsWith('/close')) throw new Error('response lost');
      return { closed: true };
    });
    await expect(
      negotiateNodeViewer(api(helper), rtc(peer), camera, viewer, new AbortController().signal),
    ).rejects.toMatchObject({
      name: 'NodeViewerNegotiationError',
      stage: 'signal-request',
    });
    expect(helper).toHaveBeenLastCalledWith({
      method: 'POST',
      path: `/api/cameras/${camera}/viewer/close`,
      data: { viewerId: viewer },
    });
  });
  it('recognizes an absent helper viewer route without exposing its response text', async () => {
    const peer = new Peer();
    peer.iceGatheringState = 'complete';
    const helper = vi.fn(async () => {
      throw { message: 'Error invoking remote method: helper_viewer_route_missing' };
    });
    await expect(
      negotiateNodeViewer(api(helper), rtc(peer), camera, viewer, new AbortController().signal),
    ).rejects.toMatchObject({
      name: 'NodeViewerNegotiationError',
      stage: 'helper-update-required',
      message: 'Camera viewer negotiation failed at helper-update-required.',
    });
    expect(helper).toHaveBeenLastCalledWith({
      method: 'POST',
      path: `/api/cameras/${camera}/viewer/close`,
      data: { viewerId: viewer },
    });
  });
  it('keeps an unregistered camera distinct from a missing helper route', async () => {
    const peer = new Peer();
    peer.iceGatheringState = 'complete';
    const helper = vi.fn(async () => {
      throw { message: 'helper_camera_not_registered' };
    });
    await expect(
      negotiateNodeViewer(api(helper), rtc(peer), camera, viewer, new AbortController().signal),
    ).rejects.toMatchObject({
      name: 'NodeViewerNegotiationError',
      stage: 'camera-not-registered',
    });
  });
  it('cancels ICE gathering on dismissal without creating a remote session or keeping a timer', async () => {
    vi.useFakeTimers();
    const peer = new Peer();
    const helper = vi.fn();
    const controller = new AbortController();
    const task = negotiateNodeViewer(api(helper), rtc(peer), camera, viewer, controller.signal);
    const rejected = expect(task).rejects.toThrow('closed');
    await microtasks();
    controller.abort();
    await rejected;
    expect(helper).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
  it('bounds local candidate collection when an adapter never reports completion', async () => {
    vi.useFakeTimers();
    const peer = new Peer();
    const task = gatherViewerIce(rtc(peer), new AbortController().signal, 2500);
    await vi.advanceTimersByTimeAsync(2500);
    await task;
    expect(vi.getTimerCount()).toBe(0);
  });
  it('settles quickly after a LAN UDP host candidate arrives without waiting for virtual NIC timeouts', async () => {
    vi.useFakeTimers();
    const peer = new Peer();
    const task = gatherViewerIce(rtc(peer), new AbortController().signal, 2500);
    const event = new Event('icecandidate') as Event & { candidate?: { candidate: string } };
    event.candidate = { candidate: 'candidate:1 1 udp 2122260223 192.168.5.10 51234 typ host' };
    peer.dispatchEvent(event);
    await vi.advanceTimersByTimeAsync(45);
    await task;
    expect(vi.getTimerCount()).toBe(0);
  });
  it('classifies invalid signaling answers without retaining remote details', async () => {
    const peer = new Peer();
    peer.iceGatheringState = 'complete';
    const helper = vi.fn(async () => ({ answer: { type: 'answer', sdp: 'rtsp://private' } }));
    await expect(
      negotiateNodeViewer(api(helper), rtc(peer), camera, viewer, new AbortController().signal),
    ).rejects.toMatchObject({
      name: 'NodeViewerNegotiationError',
      stage: 'invalid-answer',
    });
    expect(peer.setRemoteDescription).not.toHaveBeenCalled();
  });
  it('classifies local peer failures at the operation that failed', async () => {
    const peer = new Peer();
    peer.createOffer.mockRejectedValueOnce(new Error('private network detail'));
    await expect(
      negotiateNodeViewer(api(vi.fn()), rtc(peer), camera, viewer, new AbortController().signal),
    ).rejects.toMatchObject({
      name: 'NodeViewerNegotiationError',
      stage: 'create-offer',
      message: 'Camera viewer negotiation failed at create-offer.',
    });
  });
});
