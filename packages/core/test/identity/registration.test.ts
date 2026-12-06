/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { expect, it, vi } from 'vitest';
import { AtomicRoomMoveCoordinator, InMemoryRoomMoveRepository } from '../../src/identity/index.js';
import type { HausDevice } from '../../src/device/types.js';

it('reapplies an unchanged home catalog without cloning and saving the entire identity graph', async () => {
  const repository = new InMemoryRoomMoveRepository();
  const coordinator = new AtomicRoomMoveCoordinator('house', repository);
  const rooms = Array.from({ length: 30 }, (_, i) => ({ id: `room-${i}`, name: `Room ${i}` }));
  for (const room of rooms) await coordinator.registerRoom(room);
  const device: HausDevice = {
    id: 'camera',
    name: 'Outdoor',
    category: 'cameras',
    roomId: 'room-0',
    source: { instanceId: 'bridge', externalId: 'installed' },
    availability: 'online',
    connectivity: { protocol: 'local_ip' },
    endpoints: [],
  };
  const registered = await coordinator.registerDevice(device);
  const save = vi.spyOn(repository, 'save');
  const registration = vi.spyOn(repository, 'saveDeviceRegistration');
  for (let refresh = 0; refresh < 3; refresh++) {
    for (const room of rooms) await coordinator.registerRoom({ name: room.name, id: room.id });
    await coordinator.registerDevice(structuredClone(registered));
  }
  expect(save).not.toHaveBeenCalled();
  expect(registration).not.toHaveBeenCalled();
  const unchanged = await coordinator.registerDevice(structuredClone(registered));
  expect(unchanged).not.toBe(coordinator.getDevice(device.id));
  expect(unchanged.endpoints).not.toBe(coordinator.getDevice(device.id)?.endpoints);
  expect(coordinator.getDevice(device.id)?.name).toBe('Outdoor');
  expect(coordinator.getPhysicalActionCount()).toBe(0);
  expect(coordinator.resolveAddressOrId(coordinator.getPrimaryAddress(device.id) ?? '')).toBe(
    device.id,
  );
});

it('checks equality inside the serial queue and preserves atomic persistence failures', async () => {
  const repository = new InMemoryRoomMoveRepository();
  const coordinator = new AtomicRoomMoveCoordinator('house', repository);
  const room = { id: 'porch', name: 'Porch' };
  await coordinator.registerRoom(room);
  await Promise.all([
    coordinator.registerRoom({ ...room, icon: 'camera' }),
    coordinator.registerRoom({ ...room }),
  ]);
  expect((await repository.load('house'))?.rooms.porch).toEqual(room);
  repository.injectNextSaveFailure(new Error('fixture_write_failed'));
  await coordinator.registerRoom({ ...room });
  await expect(coordinator.registerRoom({ ...room, name: 'Renamed' })).rejects.toThrow(
    'fixture_write_failed',
  );
  expect((await repository.load('house'))?.rooms.porch).toEqual(room);
  await coordinator.registerRoom({ ...room, name: 'Renamed' });
  expect((await repository.load('house'))?.rooms.porch?.name).toBe('Renamed');
});
