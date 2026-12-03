/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { constants } from 'node:crypto';
import { isIP } from 'node:net';
import {
  checkServerIdentity,
  connect,
  createSecureContext,
  type SecureContextOptions,
  type TLSSocket,
  type TlsOptions,
} from 'node:tls';
import {
  HYBRID_TLS_GROUP,
  type ConnectionSecurity,
  type SecurityPolicy,
} from '@haus/core/protocol';

export interface TlsProviderCapabilities {
  readonly provider: 'node-openssl' | 'bun-tls';
  readonly nodeVersion: string;
  readonly opensslVersion: string;
  readonly hybridContextSupported: boolean;
  readonly negotiatedGroupObservable: boolean;
  readonly hybridGroupConstrainable: boolean;
}

/** Context creation is capability detection, not evidence of an actual negotiated group. */
export function tlsProviderCapabilities(): TlsProviderCapabilities {
  let hybridContextSupported = false;
  try {
    createSecureContext({
      minVersion: 'TLSv1.3',
      maxVersion: 'TLSv1.3',
      ecdhCurve: HYBRID_TLS_GROUP,
    });
    hybridContextSupported = true;
  } catch {
    hybridContextSupported = false;
  }
  const provider = process.versions.bun ? 'bun-tls' : 'node-openssl';
  return {
    provider,
    nodeVersion: process.version,
    opensslVersion: process.versions.openssl,
    hybridContextSupported,
    // Bun's TLS compatibility layer cannot expose the negotiated group to this client.
    negotiatedGroupObservable: !process.versions.bun,
    // Bun's TLS API can constrain a client to the one required group; success against a
    // hybrid-only listener is the evidence used when its socket omits group metadata.
    hybridGroupConstrainable: provider === 'bun-tls' && hybridContextSupported,
  };
}

export function tlsProfileOptions(policy: SecurityPolicy): SecureContextOptions {
  const capabilities = tlsProviderCapabilities();
  const supportsHybrid =
    capabilities.hybridContextSupported &&
    (capabilities.negotiatedGroupObservable || capabilities.hybridGroupConstrainable);
  if (policy !== 'legacy-restricted' && !supportsHybrid)
    throw new Error(
      capabilities.hybridContextSupported
        ? 'hybrid_tls_group_unobservable'
        : 'hybrid_tls_provider_unavailable',
    );
  if (policy === 'hybrid-preferred' && !capabilities.negotiatedGroupObservable)
    throw new Error('hybrid_tls_group_unobservable');
  return {
    minVersion: 'TLSv1.3',
    maxVersion: 'TLSv1.3',
    ecdhCurve:
      policy === 'hybrid-required'
        ? HYBRID_TLS_GROUP
        : policy === 'hybrid-preferred'
          ? `${HYBRID_TLS_GROUP}:X25519:prime256v1`
          : 'X25519:prime256v1',
    secureOptions: constants.SSL_OP_NO_TICKET,
  };
}

/** Call only on a client socket; Node does not expose negotiated-group evidence on servers. */
export function inspectConnectionSecurity(socket: TLSSocket): ConnectionSecurity {
  const ephemeral: unknown = socket.getEphemeralKeyInfo();
  const name =
    ephemeral &&
    typeof ephemeral === 'object' &&
    'name' in ephemeral &&
    typeof ephemeral.name === 'string'
      ? ephemeral.name
      : null;
  const peer = socket.getPeerCertificate();
  return {
    version: 1,
    protocol: socket.getProtocol(),
    negotiatedGroup: name,
    ...(name ? { negotiatedGroupEvidence: 'observed' as const } : {}),
    keyEstablishment: name === HYBRID_TLS_GROUP ? 'hybrid' : name ? 'classical' : 'unknown',
    certificateAuthenticated: socket.authorized,
    authentication: socket.authorized ? 'classical-certificate' : 'unknown',
    resumed: socket.isSessionReused(),
    peerFingerprint256: peer.fingerprint256 ?? null,
  };
}

export function enforceClientSecurity(
  socket: TLSSocket,
  policy: SecurityPolicy,
  configuredGroup?: string,
): ConnectionSecurity {
  const observed = inspectConnectionSecurity(socket);
  const constrainedHybrid =
    observed.negotiatedGroup === null &&
    configuredGroup === HYBRID_TLS_GROUP &&
    tlsProviderCapabilities().hybridGroupConstrainable;
  const info: ConnectionSecurity = constrainedHybrid
    ? {
        ...observed,
        negotiatedGroup: HYBRID_TLS_GROUP,
        negotiatedGroupEvidence: 'constrained',
        keyEstablishment: 'hybrid',
      }
    : observed;
  if (
    !info.certificateAuthenticated ||
    info.protocol !== 'TLSv1.3' ||
    info.resumed ||
    (policy === 'hybrid-required' && info.keyEstablishment !== 'hybrid')
  ) {
    socket.destroy();
    throw new Error(
      policy === 'hybrid-required' && info.negotiatedGroup === null
        ? 'hybrid_tls_group_unobservable'
        : 'connection_security_profile_rejected',
    );
  }
  return info;
}

/** A required listener offers one group and refuses resumed sessions before accepting application data. */
export function hybridServerOptions(input: {
  readonly key: string | Buffer;
  readonly cert: string | Buffer;
}): TlsOptions {
  return {
    ...tlsProfileOptions('hybrid-required'),
    ...input,
    // TLS 1.3 ticket handling differs among providers. Also reject resumption in the listener.
    sessionTimeout: 1,
  };
}

export function enforceFreshServerHandshake(socket: TLSSocket): void {
  if (socket.getProtocol() !== 'TLSv1.3' || socket.isSessionReused()) {
    socket.destroy();
    throw new Error('fresh_hybrid_handshake_required');
  }
}

/** Authenticated fresh TLS; callers cannot disable verification, inject PSKs or pass a saved session. */
export function connectSecureChannel(input: {
  readonly host: string;
  readonly port: number;
  readonly servername?: string;
  readonly ca?: string | Buffer;
  readonly expectedFingerprint256?: string;
  readonly policy?: SecurityPolicy;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
}): Promise<{ readonly socket: TLSSocket; readonly security: ConnectionSecurity }> {
  const policy = input.policy ?? 'hybrid-required';
  const profile = tlsProfileOptions(policy);
  input.signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const socket = connect({
      ...profile,
      host: input.host,
      port: input.port,
      servername: input.servername ?? (isIP(input.host) ? undefined : input.host),
      ca: input.ca,
      rejectUnauthorized: true,
      checkServerIdentity,
      session: undefined,
    });
    let settled = false;
    const cleanup = () => {
      clearTimeout(timer);
      input.signal?.removeEventListener('abort', abort);
    };
    const fail = (error: Error) => {
      if (settled) {
        socket.destroy();
        return;
      }
      settled = true;
      cleanup();
      socket.destroy();
      reject(error);
    };
    const abort = () => fail(new Error('secure_channel_aborted'));
    const timer = setTimeout(
      () => fail(new Error('secure_channel_timeout')),
      input.timeoutMs ?? 5000,
    );
    socket.on('error', fail);
    socket.once('close', () => {
      if (!settled) fail(new Error('secure_channel_closed'));
    });
    socket.once('secureConnect', () => {
      try {
        const security = enforceClientSecurity(socket, policy, profile.ecdhCurve);
        if (
          input.expectedFingerprint256 &&
          security.peerFingerprint256 !== input.expectedFingerprint256
        ) {
          throw new Error('peer_identity_changed');
        }
        settled = true;
        cleanup();
        // Preserve an error handler after ownership transfers to the caller.
        resolve({ socket, security });
      } catch (error) {
        fail(error instanceof Error ? error : new Error('secure_channel_rejected'));
      }
    });
    input.signal?.addEventListener('abort', abort, { once: true });
  });
}
