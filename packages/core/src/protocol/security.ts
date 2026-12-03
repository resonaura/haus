/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

export type SecurityPolicy = 'hybrid-required' | 'hybrid-preferred' | 'legacy-restricted';
export const HYBRID_TLS_GROUP = 'X25519MLKEM768';

/** Persist only after an authenticated hybrid connection and logical-session proof. */
export interface HubTransportTrust {
  readonly version: 1;
  readonly policy: 'hybrid-required';
  readonly origin: string;
  readonly peerFingerprint256: string;
  readonly verifiedAt: number;
}

export function validHubTransportTrust(value: unknown): value is HubTransportTrust {
  if (!value || typeof value !== 'object') return false;
  const trust = value as Record<string, unknown>;
  if (
    trust.version !== 1 ||
    trust.policy !== 'hybrid-required' ||
    typeof trust.origin !== 'string' ||
    typeof trust.peerFingerprint256 !== 'string' ||
    !/^(?:[A-F0-9]{2}:){31}[A-F0-9]{2}$/.test(trust.peerFingerprint256) ||
    typeof trust.verifiedAt !== 'number' ||
    !Number.isSafeInteger(trust.verifiedAt) ||
    trust.verifiedAt < 0
  )
    return false;
  try {
    const url = new URL(trust.origin);
    return (
      url.protocol === 'https:' && url.origin === trust.origin && !url.username && !url.password
    );
  } catch {
    return false;
  }
}

export interface ConnectionSecurity {
  readonly version: 1;
  readonly protocol: string | null;
  readonly keyEstablishment: 'hybrid' | 'classical' | 'unknown';
  readonly negotiatedGroup: string | null;
  readonly negotiatedGroupEvidence?: 'observed' | 'constrained';
  readonly certificateAuthenticated: boolean;
  readonly authentication: 'classical-certificate' | 'unknown';
  readonly resumed: boolean;
  readonly peerFingerprint256: string | null;
}

/** Pinning a verified hybrid capability is monotonic; failures never authorize a downgrade. */
export function effectiveSecurityPolicy(
  policy: SecurityPolicy,
  previouslyVerifiedHybrid: boolean,
): SecurityPolicy {
  return previouslyVerifiedHybrid ? 'hybrid-required' : policy;
}
