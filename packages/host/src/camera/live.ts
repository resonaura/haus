/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/** Only typed same-camera media paths leave the desktop's credential boundary. */
export async function cameraLiveMedia(
  url: URL,
  owner: string,
  read: (
    path: string,
    init: RequestInit,
    timeout: number,
    streaming?: boolean,
  ) => Promise<Response>,
  signal?: AbortSignal,
): Promise<Response> {
  const match = /^\/(camera\.[a-z0-9_]+)\/(live\.ts|[a-zA-Z0-9_.-]+\.(?:m3u8|ts|m4s|mp4))$/.exec(
    url.pathname,
  );
  if (
    !match ||
    url.hash ||
    url.search ||
    url.protocol !== 'haus-media:' ||
    url.username ||
    url.password
  ) {
    throw new Error('Invalid live relay address.');
  }
  const continuous = match[2] === 'live.ts';
  const path = continuous
    ? `/api/cameras/${match[1]}/live.ts?owner=${encodeURIComponent(owner)}`
    : `/api/cameras/${match[1]}/live/${match[2]}`;
  const response = await read(path, { signal }, 20000, continuous);
  return new Response(response.body, {
    status: response.status,
    headers: {
      'Content-Type': response.headers.get('content-type') ?? 'application/octet-stream',
      'Cache-Control': 'no-store',
      'Access-Control-Allow-Origin': '*',
    },
  });
}
