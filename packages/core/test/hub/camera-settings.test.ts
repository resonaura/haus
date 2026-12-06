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
  ])
    expect(() => normalize(patch)).toThrow('Invalid motion recording settings.');
});
