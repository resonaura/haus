/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { expect, it } from 'vitest';
import { validateHubServiceRequest } from '../../src/hub/request.js';

const path = '/api/cameras/camera.outdoor_camera';
const normalize = (motionDetection: unknown) =>
  validateHubServiceRequest({ method: 'PATCH', path, data: { motionDetection } });

it('preserves legacy and processor-bearing Activity Assist patches at the client boundary', () => {
  for (const enabled of [true, false])
    for (const mode of ['motion', 'objects'])
      for (const processor of [
        undefined,
        'auto',
        'home',
        '6a57c7e9-7923-458c-90ce-b29a78fa3565',
        'node:miku',
      ]) {
        const motionDetection = {
          enabled,
          mode,
          ...(processor === undefined ? {} : { processor }),
        };
        expect(normalize(motionDetection)).toEqual({
          method: 'PATCH',
          path,
          data: { motionDetection },
        });
      }
});

it('rejects malformed processor choices and unknown motion parameters', () => {
  for (const processor of [
    null,
    true,
    1,
    {},
    [],
    '',
    '../miku',
    'https://miku',
    'a\nb',
    'x'.repeat(129),
  ])
    expect(() => normalize({ enabled: true, mode: 'motion', processor })).toThrow(
      'Invalid motion recording settings.',
    );
  for (const patch of [
    { enabled: 'true', mode: 'motion' },
    { enabled: true, mode: 'unknown' },
    { enabled: true, mode: 'motion', processor: 'auto', command: 'run' },
    { enabled: true, mode: 'objects', targets: [] },
    { enabled: true, mode: 'objects', targets: ['drone'] },
    { enabled: true, mode: 'objects', recognizePeople: 'yes' },
    { enabled: true, mode: 'objects', personIds: ['not-a-uuid'] },
    { enabled: true, mode: 'objects', performanceProfile: 'turbo' },
    { enabled: true, mode: 'objects', minConfidence: 0.99 },
    { enabled: true, mode: 'objects', minConfidence: 0.05 },
  ])
    expect(() => normalize(patch)).toThrow('Invalid motion recording settings.');
});

it('permits extended Activity Assist categories, Raspberry Pi profiles, and intelligence routes', () => {
  const personId = '6a57c7e9-7923-458c-90ce-b29a78fa3565';
  const eventId = '11111111-2222-3333-4444-555555555555';
  const rich = {
    enabled: true,
    mode: 'objects' as const,
    processor: 'auto',
    targets: ['person', 'pet', 'vehicle', 'package'] as const,
    recognizePeople: true,
    personIds: [personId],
    recordMap: true,
    performanceProfile: 'eco' as const,
    minConfidence: 0.45,
  };
  expect(normalize(rich)).toEqual({
    method: 'PATCH',
    path,
    data: { motionDetection: rich },
  });

  expect(
    validateHubServiceRequest({ method: 'GET', path: `/api/events/${eventId}/map` }).path,
  ).toBe(`/api/events/${eventId}/map`);
  expect(
    validateHubServiceRequest({
      method: 'GET',
      path: `${path}/activity-map?kind=package&person_id=${personId}&limit=20`,
    }).path,
  ).toContain('/activity-map');
  expect(
    validateHubServiceRequest({ method: 'GET', path: '/api/activity/capabilities' }).path,
  ).toBe('/api/activity/capabilities');
  expect(
    validateHubServiceRequest({
      method: 'POST',
      path: '/api/activity/people',
      data: { name: 'Анна', notes: 'Family' },
    }).data,
  ).toEqual({ name: 'Анна', notes: 'Family' });
  expect(
    validateHubServiceRequest({
      method: 'POST',
      path: `/api/activity/people/${personId}/samples`,
      data: { eventId, trackIndex: 1, tagTrack: true },
    }).data,
  ).toEqual({ eventId, trackIndex: 1, tagTrack: true });
  expect(
    validateHubServiceRequest({
      method: 'DELETE',
      path: `/api/activity/people/${personId}`,
    }).method,
  ).toBe('DELETE');
  expect(() =>
    validateHubServiceRequest({
      method: 'GET',
      path: `/api/events/${eventId}/frame`,
    }),
  ).toThrow();
  expect(() =>
    validateHubServiceRequest({
      method: 'POST',
      path: '/api/activity/people',
      data: { name: '', command: 'drop' },
    }),
  ).toThrow();
});
