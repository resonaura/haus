/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { expect, it, vi } from 'vitest';
import type { HttpFetch } from '@haus/ipc/http';
import { HubSessionChannel } from './channel';

it('allows only unauthenticated identity hints over remote HTTP', async () => {
  const fallback: HttpFetch = vi.fn(async () => new Response('{}', { status: 200 }));
  const channel = new HubSessionChannel(fallback);
  try {
    await expect(channel.fetch('http://192.168.1.20/api/auth/identity')).resolves.toMatchObject({ ok: true });
    await expect(channel.fetch('http://192.168.1.20/api/auth/identity', {
      headers: { authorization: 'Bearer secret' },
    })).rejects.toThrow('hub_cleartext_credentials_rejected');
    await expect(channel.fetch('http://192.168.1.20/api/auth/resume', {
      method: 'POST', headers: { authorization: 'Bearer secret' }, body: '{}',
    })).rejects.toThrow('hub_cleartext_credentials_rejected');
    expect(fallback).toHaveBeenCalledTimes(1);
  } finally {
    channel.close();
  }
});

it('keeps explicitly loopback HTTP usable for isolated and local compatibility', async () => {
  const fallback: HttpFetch = vi.fn(async () => new Response('{}', { status: 200 }));
  const channel = new HubSessionChannel(fallback);
  try {
    await expect(channel.fetch('http://127.0.0.1:8123/api/auth/resume', {
      method: 'POST', headers: { authorization: 'Bearer local' }, body: '{}',
    })).resolves.toMatchObject({ ok: true });
    expect(fallback).toHaveBeenCalledTimes(1);
  } finally {
    channel.close();
  }
});
