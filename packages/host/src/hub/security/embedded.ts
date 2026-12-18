/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { Agent } from 'node:https';
import { connect, type PeerCertificate } from 'node:tls';
import { X509Certificate } from 'node:crypto';
import { agentFetch, type HttpFetch } from '@haus/ipc/http';
import { embeddedRequest, verifyEmbeddedIdentity } from '@haus/core/hub';
import type { ConnectionSecurity } from '@haus/core/protocol';

function fingerprint(cert: PeerCertificate) {
  return cert.fingerprint256.replaceAll(':', '').toLowerCase();
}

/** Fetch only the self-signed leaf. No HTTP, credentials or other application bytes on this socket.
 * A trusted full pin is mandatory before opening a socket. HTTPS and WSS verify chain and pin again. */
async function readLeaf(url: URL, pin: string): Promise<X509Certificate> {
  if (!/^[a-f0-9]{64}$/.test(pin) || url.protocol !== 'https:' || url.username || url.password)
    throw new Error('embedded_pin_required');
  return new Promise((resolve, reject) => {
    const socket = connect({
      host: url.hostname.replace(/^\[|\]$/g, ''),
      port: Number(url.port || 443),
      minVersion: 'TLSv1.2',
      rejectUnauthorized: false,
    });
    const timer = setTimeout(() => socket.destroy(new Error('embedded_tls_timeout')), 8000);
    socket.once('error', reject);
    socket.once('close', () => {
      clearTimeout(timer);
      reject(new Error('embedded_tls_closed'));
    });
    socket.once('secureConnect', () => {
      try {
        const peer = socket.getPeerCertificate();
        if (!peer?.raw || fingerprint(peer) !== pin) throw new Error('embedded_pin_mismatch');
        const cert = new X509Certificate(peer.raw);
        if (
          !cert.verify(cert.publicKey) ||
          cert.subject !== cert.issuer ||
          Date.parse(cert.validFrom) > Date.now() ||
          Date.parse(cert.validTo) <= Date.now()
        )
          throw new Error('invalid_embedded_certificate');
        resolve(cert);
      } catch (error) {
        reject(error);
      } finally {
        socket.destroy();
      }
    });
  });
}

export class EmbeddedTransport {
  readonly fetch: HttpFetch;
  readonly agent: Agent;
  readonly security: ConnectionSecurity;
  constructor(
    readonly origin: string,
    readonly pin: string,
    cert: X509Certificate,
  ) {
    this.agent = new Agent({
      ca: cert.toString(),
      rejectUnauthorized: true,
      minVersion: 'TLSv1.2',
      keepAlive: true,
      maxSockets: 2,
      maxFreeSockets: 1,
      maxCachedSessions: 0,
      checkServerIdentity: (_host, peer) =>
        fingerprint(peer) === pin ? undefined : new Error('embedded_pin_mismatch'),
    });
    this.fetch = agentFetch(origin, this.agent);
    this.security = {
      version: 1,
      protocol: null,
      keyEstablishment: 'classical',
      negotiatedGroup: null,
      certificateAuthenticated: true,
      authentication: 'classical-certificate',
      resumed: false,
      peerFingerprint256: cert.fingerprint256,
    };
  }
  close() {
    this.agent.destroy();
  }
}

export async function openEmbedded(origin: string, pin: string) {
  const url = new URL(origin);
  if (origin !== url.origin) throw new Error('invalid_embedded_address');
  const transport = new EmbeddedTransport(origin, pin, await readLeaf(url, pin));
  try {
    const request = embeddedRequest(transport.fetch, origin);
    const hub = verifyEmbeddedIdentity(await request('/api/auth/identity'), origin, pin);
    return { transport, hub };
  } catch (error) {
    transport.close();
    throw error;
  }
}
