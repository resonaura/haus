/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { validateSessionCredentials, type ClientSessionCredentials } from '../auth/index.js';
import { isRecord } from '../record.js';

/** Explicit out-of-band full DER SHA-256 pin. Discovery TXT and the short QR hint are not trust roots. */
export function embeddedAddress(input: unknown) {
  if (typeof input !== 'string' || input.length > 2048 || !input.includes('#nano-sha256=')) return;
  const url = new URL(input.trim());
  const match = /^#nano-sha256=([a-fA-F0-9]{64})$/.exec(url.hash);
  if (
    !match ||
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search
  )
    throw new Error('invalid_embedded_address');
  const pin = match[1].toLowerCase();
  return { origin: url.origin, pin, address: url.origin + '/#nano-sha256=' + pin };
}

export type EmbeddedRequest = (
  path: string,
  data?: Record<string, unknown>,
  token?: string,
) => Promise<unknown>;

export interface EmbeddedIdentity {
  hubId: string;
  homeId: string;
  hubUrl: string;
  nanoPin: string;
}

export function verifyEmbeddedIdentity(
  value: unknown,
  hubUrl: string,
  nanoPin: string,
): EmbeddedIdentity {
  const hub = isRecord(value) && isRecord(value.hub) ? value.hub : undefined;
  if (
    !hub ||
    hub.tlsFingerprint !== nanoPin ||
    typeof hub.hubId !== 'string' ||
    !hub.hubId ||
    typeof hub.homeId !== 'string' ||
    !hub.homeId ||
    typeof hub.product !== 'string' ||
    !/^(nano|mini)(-|$)/.test(hub.product)
  )
    throw new Error('embedded_identity_mismatch');
  return { hubUrl, nanoPin, hubId: hub.hubId, homeId: hub.homeId };
}

export async function provisionEmbedded(
  request: EmbeddedRequest,
  hub: EmbeddedIdentity,
  ssid: string,
  password: string,
  pop: string,
) {
  if (!/^\d{8}$/.test(pop) || !ssid || ssid.length > 32 || password.length > 64)
    throw new Error('invalid_provisioning_request');
  const reply = await request('/api/provisioning/wifi', { ssid, password, pop });
  if (!isRecord(reply) || reply.provisioned !== true || reply.ssid !== ssid)
    throw new Error('provisioning_unconfirmed');
  return { hubId: hub.hubId, provisioned: true };
}

export async function startEmbeddedPairing(
  request: EmbeddedRequest,
  hub: EmbeddedIdentity,
  clientName: string,
) {
  const offer = await request('/api/auth/challenge', { clientName });
  if (
    !isRecord(offer) ||
    typeof offer.sessionId !== 'string' ||
    !offer.sessionId ||
    typeof offer.nonce !== 'string' ||
    !/^[a-f0-9]{32}$/.test(offer.nonce) ||
    typeof offer.requiresPop !== 'boolean' ||
    typeof offer.requiresApproval !== 'boolean' ||
    offer.requiresPop === offer.requiresApproval
  )
    throw new Error('invalid_embedded_challenge');
  return {
    ...hub,
    clientName,
    sessionId: offer.sessionId,
    nonce: offer.nonce,
    claim: offer.requiresPop,
  };
}

export type EmbeddedChallenge = Awaited<ReturnType<typeof startEmbeddedPairing>>;

function credentials(
  result: unknown,
  base: EmbeddedIdentity & { clientName: string; clientId: string },
  now: number,
) {
  const record = isRecord(result) && isRecord(result.credentials) ? result.credentials : undefined;
  if (
    !record ||
    typeof record.expiresInMs !== 'number' ||
    !Number.isSafeInteger(record.expiresInMs) ||
    record.expiresInMs <= 0 ||
    record.expiresInMs > 31 * 86400000 ||
    typeof record.sessionToken !== 'string' ||
    !/^[a-f0-9]{64}$/.test(record.sessionToken) ||
    typeof record.refreshToken !== 'string' ||
    !/^[a-f0-9]{64}$/.test(record.refreshToken)
  )
    throw new Error('invalid_embedded_session');
  const session = validateSessionCredentials({
    ...base,
    sessionId: record.sessionId,
    sessionToken: record.sessionToken,
    refreshToken: record.refreshToken,
    clientRole: record.role,
    expiresAt: now + record.expiresInMs,
  });
  if (!session || session.clientRole === 'node') throw new Error('invalid_embedded_session');
  return session;
}

export async function finishEmbeddedPairing(
  request: EmbeddedRequest,
  challenge: EmbeddedChallenge,
  clientId: string,
  code: string,
  now = Date.now(),
) {
  const { hubId, homeId, sessionId, nonce, clientName, claim } = challenge;
  if (!(claim ? /^\d{8}$/ : /^\d{6}$/).test(code)) throw new Error('invalid_pairing_code');
  const result = await request('/api/auth/confirm', {
    sessionId,
    nonce,
    clientId,
    clientName,
    expectedHomeId: homeId,
    expectedHubId: hubId,
    ...(claim ? { setupPop: code } : { challengeCode: code }),
  });
  if (
    !isRecord(result) ||
    !isRecord(result.grant) ||
    typeof result.grant.grantId !== 'string' ||
    !result.grant.grantId
  )
    throw new Error('invalid_embedded_grant');
  return credentials(
    await request('/api/auth/pair', { grantId: result.grant.grantId }),
    { ...challenge, clientId },
    now,
  );
}

/** The Hub's expiresAt is an uptime counter. Only translate the remaining duration. */
export async function resumeEmbedded(
  request: EmbeddedRequest,
  current: ClientSessionCredentials,
  now = Date.now(),
) {
  if (!current.nanoPin) throw new Error('missing_embedded_pin');
  const { sessionId, sessionToken, refreshToken, nanoPin } = current;
  const hub = verifyEmbeddedIdentity(await request('/api/auth/identity'), current.hubUrl, nanoPin);
  if (hub.hubId !== current.hubId || hub.homeId !== current.homeId)
    throw new Error('embedded_identity_mismatch');
  if (current.expiresAt - now > 60000 || !refreshToken) {
    try {
      const value = await request('/api/auth/resume', { sessionId }, sessionToken);
      const proof =
        isRecord(value) && value.status === 'active' && isRecord(value.session)
          ? value.session
          : undefined;
      if (
        !proof ||
        proof.sessionId !== sessionId ||
        proof.clientId !== current.clientId ||
        proof.role !== current.clientRole ||
        typeof proof.expiresInMs !== 'number' ||
        proof.expiresInMs <= 0 ||
        !Number.isSafeInteger(proof.expiresInMs) ||
        proof.expiresInMs > 31 * 86400000
      )
        throw new Error('embedded_session_mismatch');
      return { ...current, expiresAt: now + proof.expiresInMs };
    } catch (error) {
      if (!refreshToken || !(error instanceof Error && Reflect.get(error, 'status') === 401))
        throw error;
    }
  }
  const next = credentials(
    await request('/api/auth/refresh', { sessionId, refreshToken }),
    { ...current, nanoPin },
    now,
  );
  if (next.sessionId !== sessionId || next.clientRole !== current.clientRole)
    throw new Error('embedded_session_mismatch');
  return next;
}

export function embeddedRequest(
  fetchPinned: (url: string, init: RequestInit) => Promise<Response>,
  origin: string,
): EmbeddedRequest {
  return async (path, data, token) => {
    const res = await fetchPinned(origin + path, {
      method: data ? 'POST' : 'GET',
      redirect: 'error',
      headers: {
        ...(token ? { authorization: 'Bearer ' + token } : {}),
        ...(data ? { 'content-type': 'application/json' } : {}),
      },
      ...(data ? { body: JSON.stringify(data) } : {}),
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) {
      await res.body?.cancel();
      throw Object.assign(new Error('embedded_http_' + res.status), { status: res.status });
    }
    return res.json();
  };
}
