/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { expect, it } from 'vitest';
import type { HausDevice } from '../../src/device/types.js';
import {
  AtomicRoomMoveCoordinator,
  InMemoryRoomMoveRepository,
  deriveDeviceHausAddress,
  deriveEndpointHausAddress,
  formatAddress,
  parseAddress,
  resolveGlobalDomain,
} from '../../src/identity/index.js';

const device: HausDevice = {
  id: 'installed-camera',
  name: 'Front Camera',
  category: 'cameras',
  roomId: 'porch',
  address: 'cameras::porch:front-camera',
  source: { instanceId: 'installed-bridge', externalId: 'serial' },
  availability: 'offline',
  connectivity: { protocol: 'local_ip' },
  endpoints: [
    {
      id: 'installed-video',
      name: 'Video',
      category: 'cameras',
      address: 'cameras::porch:front-camera:video',
      mediaId: 'camera.front',
      capabilities: [],
      readings: {},
    },
  ],
};

it('formats canonical camera addresses while accepting historical input', () => {
  expect(parseAddress(device.address)?.type).toBe('cameras');
  expect(formatAddress({ type: 'cameras', area: 'porch', device: 'front-camera' })).toBe(
    'camera::porch:front-camera',
  );
  expect(resolveGlobalDomain('cameras')).toBe('camera');
  expect(deriveDeviceHausAddress({ existingAddress: device.address })).toBe(
    'camera::porch:front-camera',
  );
  expect(deriveEndpointHausAddress({ existingAddress: device.endpoints[0]?.address })).toBe(
    'camera::porch:front-camera:video',
  );
});

it('retains old addresses through registration, reopen and room changes without physical actions', async () => {
  const repo = new InMemoryRoomMoveRepository(),
    first = new AtomicRoomMoveCoordinator('house', repo);
  await first.registerRoom({ id: 'porch', name: 'Porch' });
  await first.registerRoom({ id: 'garden', name: 'Garden' });
  const registered = await first.registerDevice(device);
  expect(registered.id).toBe(device.id);
  expect(registered.endpoints[0]?.mediaId).toBe('camera.front');
  expect(registered.endpoints[0]?.address).toBe('camera::porch:front-camera:video');
  await first.recordArchive({
    recordingId: 'existing-recording',
    canonicalCameraId: device.id,
    recordedAddress: device.address ?? '',
    archiveDigest: 'unchanged-digest',
    roomIdAtCapture: 'porch',
    createdAt: '2026-12-01T00:00:00Z',
  });
  const reopened = new AtomicRoomMoveCoordinator('house', repo);
  await reopened.initialize();
  for (const address of ['cameras::porch:front-camera', 'camera::porch:front-camera'])
    expect(reopened.resolveAddressOrId(address)).toBe(device.id);
  for (const address of ['cameras::porch:front-camera:video', 'camera::porch:front-camera:video'])
    expect(reopened.resolveAddressOrId(address)).toBe('installed-video');
  await reopened.moveDeviceToRoom({
    homeId: 'house',
    deviceId: device.id,
    targetRoomId: 'garden',
    actor: { actorId: 'owner', role: 'owner' },
  });
  expect(reopened.getPrimaryAddress(device.id)).toBe('camera::garden:front-camera');
  expect(reopened.resolveAddressOrId('cameras::porch:front-camera')).toBe(device.id);
  expect(reopened.getArchivesForCanonicalCamera(device.id)[0]?.recordedAddress).toBe(
    device.address,
  );
  expect(reopened.getPhysicalActionCount()).toBe(0);
});

it('refuses to steal a reserved legacy camera alias', async () => {
  const coordinator = new AtomicRoomMoveCoordinator('house');
  await coordinator.registerAlias('cameras::porch:front-camera', 'other-camera');
  await expect(coordinator.registerDevice(device)).rejects.toThrow('identity_address_conflict');
  expect(coordinator.getDevice(device.id)).toBeUndefined();
  expect(coordinator.resolveAddressOrId('cameras::porch:front-camera')).toBe('other-camera');
  expect(coordinator.resolveAddressOrId('camera::porch:front-camera')).toBeUndefined();
});
