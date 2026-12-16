/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/**
 * Signed GitHub Releases OTA distribution catalog evaluator (§21 / §56).
 * Enforces GitHub Releases HTTPS origin, DEV/PROD trust-domain separation, freeze &
 * rollback protection, hardware compatibility matching, and multi-MCU update ordering
 * (e.g. Mini updates radio coprocessors before main MCU).
 */

import { canonical, type ReleaseManifest, type TrustDomain } from './releases.js';
import { sha256 } from './sha256.js';

export interface OtaCatalogEntry {
  readonly manifest: ReleaseManifest;
  readonly downloadUrl: string;
  /** Ordered MCU roles for multi-MCU targets (e.g. `['rcp', 'net', 'main']`). */
  readonly multiMcuOrder?: readonly string[];
}

export interface SignedOtaCatalog {
  readonly schema: 'haus.ota.catalog.v1';
  readonly domain: TrustDomain;
  readonly catalogVersion: number;
  readonly publishedAtMs: number;
  readonly expiresAtMs: number;
  readonly entries: readonly OtaCatalogEntry[];
  /** Hex SHA-256 of canonical catalog body; signed externally by Ed25519 root/release key. */
  readonly bodySha256: string;
  readonly signatureB64: string;
}

export interface OtaSelectionResult {
  readonly eligible: boolean;
  readonly reason?: string;
  readonly entry?: OtaCatalogEntry;
  readonly applyOrder?: readonly string[];
}

const GITHUB_RELEASE_PREFIX =
  /^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/releases\/download\//;

export function catalogCanonicalDigest(
  catalog: Omit<SignedOtaCatalog, 'bodySha256' | 'signatureB64'>,
): string {
  return sha256(canonical(catalog));
}

export function isAuthorizedReleaseOrigin(url: string): boolean {
  return GITHUB_RELEASE_PREFIX.test(url);
}

export function evaluateOtaCatalog(
  catalog: SignedOtaCatalog,
  options: {
    readonly expectedDomain: TrustDomain;
    readonly product: ReleaseManifest['product'];
    readonly board: string;
    readonly currentSequence: number;
    readonly minCatalogVersion: number;
    readonly nowMs: number;
    readonly verifySignature: (digestHex: string, signatureB64: string) => boolean;
  },
): OtaSelectionResult {
  if (catalog.schema !== 'haus.ota.catalog.v1')
    return { eligible: false, reason: 'invalid_schema' };
  if (catalog.domain !== options.expectedDomain)
    return { eligible: false, reason: 'trust_domain_mismatch' };
  if (catalog.catalogVersion < options.minCatalogVersion)
    return { eligible: false, reason: 'catalog_rollback' };
  if (options.nowMs > catalog.expiresAtMs) return { eligible: false, reason: 'catalog_expired' };

  const expectedDigest = catalogCanonicalDigest({
    schema: catalog.schema,
    domain: catalog.domain,
    catalogVersion: catalog.catalogVersion,
    publishedAtMs: catalog.publishedAtMs,
    expiresAtMs: catalog.expiresAtMs,
    entries: catalog.entries,
  });
  if (expectedDigest !== catalog.bodySha256) return { eligible: false, reason: 'digest_mismatch' };
  if (!options.verifySignature(expectedDigest, catalog.signatureB64)) {
    return { eligible: false, reason: 'invalid_signature' };
  }

  const match = catalog.entries.find(
    (entry) =>
      entry.manifest.domain === options.expectedDomain &&
      entry.manifest.product === options.product &&
      entry.manifest.target.board === options.board,
  );
  if (!match) return { eligible: false, reason: 'no_compatible_artifact' };
  if (!isAuthorizedReleaseOrigin(match.downloadUrl))
    return { eligible: false, reason: 'untrusted_origin' };
  if (match.manifest.sequence <= options.currentSequence)
    return { eligible: false, reason: 'up_to_date_or_rollback' };
  if (options.nowMs > match.manifest.expires * 1000)
    return { eligible: false, reason: 'manifest_expired' };

  const applyOrder = match.multiMcuOrder ?? match.manifest.artifacts.map((part) => part.role);
  return { eligible: true, entry: match, applyOrder };
}
