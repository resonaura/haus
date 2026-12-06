/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { randomUUID } from 'node:crypto';
import type { BridgeOptions, Camera, Entry, Route, SourceSession } from '../contracts.js';
import type { HomeKitMedia } from '../media.js';
import { isLocalMediaNode, redactHomeKitError } from './net.js';

export interface RouteHost {
  cluster: BridgeOptions['cluster'];
  sessions: BridgeOptions['sessions'];
  registry: BridgeOptions['registry'];
  resolveSource: BridgeOptions['resolveSource'];
  localInputs: Map<string, { cameraId: string; url: string }>;
  settings(id: string): { enabled: boolean; processor: string };
  cameraActive(entry: Entry): boolean;
  address(): string;
  localWorker(): Promise<HomeKitMedia>;
}

const failure = () => Error('HomeKit media is unavailable. Check the camera worker in Haus.');

async function localRoute(host: RouteHost, camera: Camera, owner: string): Promise<Route> {
  const { url } = host.resolveSource(camera, host.registry(), { local: true });
  if (!url) throw failure();
  host.localInputs.set(owner, { cameraId: camera.id, url });
  return {
    local: await host.localWorker(),
    name: 'Haus Hub',
    context: { cameraId: camera.id, sessionId: randomUUID(), owner, address: host.address() },
  };
}

function hasHomeKitMedia(host: RouteHost, nodeId: string): boolean {
  return (
    isLocalMediaNode(nodeId) ||
    host.cluster.health.get(nodeId)?.remote?.features?.homekitMedia === true
  );
}

async function sessionRoute(
  host: RouteHost,
  camera: Camera,
  owner: string,
  source: SourceSession,
): Promise<Route> {
  return {
    node: source.node,
    name: source.node.name || (isLocalMediaNode(source.node.id) ? 'Haus Hub' : source.node.id),
    source,
    context: {
      cameraId: camera.id,
      sessionId: source.id,
      owner,
      address: await host.sessions.advertiseHost(source.node),
    },
  };
}

/** Choose a worker for HomeKit media, sharing local-camera-runtime when available and falling back cleanly. */
export async function resolveHomeKitRoute(
  host: RouteHost,
  entry: Entry,
  owner: string,
  live = false,
): Promise<Route> {
  const camera = host.registry().cameras.find((item) => item.id === entry.cameraId);
  if (!camera?.available || entry.closed || !host.cameraActive(entry)) throw failure();
  const settings = host.settings(camera.id);
  const localNode = host.sessions.localNode?.node;

  if (settings.processor === 'home') {
    if (localNode) {
      try {
        const source = await host.sessions.ensure(camera, owner, false, localNode, true);
        if (hasHomeKitMedia(host, source.node.id))
          return await sessionRoute(host, camera, owner, source);
        await host.sessions.release(camera.id, owner).catch(() => {});
      } catch (error) {
        console.warn('[homekit] local runtime session fallback:', redactHomeKitError(error));
      }
    }
    return localRoute(host, camera, owner);
  }

  if (settings.processor === 'auto') {
    const hasRemoteStream = host.cluster
      .nodes()
      .some((node) => node.enabled && node.roles.includes('stream'));
    if (!hasRemoteStream && !localNode) return localRoute(host, camera, owner);
    let incompatibleWorker: string | undefined;
    try {
      const source = live
        ? await host.sessions.ensureLive(camera, owner)
        : await host.sessions.ensure(camera, owner, false, undefined, true);
      if (hasHomeKitMedia(host, source.node.id))
        return await sessionRoute(host, camera, owner, source);
      await host.sessions.release(camera.id, owner).catch(() => {});
      incompatibleWorker = source.node.id;
    } catch (error) {
      if (hasRemoteStream) {
        console.warn(
          '[homekit] automatic worker route unavailable; preserving single camera owner:',
          redactHomeKitError(error),
        );
        throw failure();
      }
      console.warn('[homekit] automatic worker route fallback:', redactHomeKitError(error));
    }
    if (incompatibleWorker) {
      if (hasRemoteStream) {
        console.warn(
          '[homekit] worker lacks HomeKit media; waiting for compatible worker:',
          incompatibleWorker,
        );
        throw failure();
      }
      console.warn(
        '[homekit] worker lacks HomeKit media; falling back to local encoder:',
        incompatibleWorker,
      );
    }
    return localRoute(host, camera, owner);
  }

  const node = host.cluster.nodes().find((item) => item.id === settings.processor);
  if (!node || !hasHomeKitMedia(host, node.id)) throw failure();
  const source = await host.sessions.ensure(camera, owner, false, node, true);
  if (!hasHomeKitMedia(host, source.node.id))
    throw Error('Update this NVR worker to enable HomeKit media.');
  return sessionRoute(host, camera, owner, source);
}
