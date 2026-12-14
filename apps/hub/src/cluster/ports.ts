/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { TerminalTicketResponse } from '@haus/core/protocol';

/*
 * Ports the cluster domain consumes and other domains implement (Phase 78 §9): cluster owns
 * the token, so it never imports the implementing domain.
 */

/** Issues a terminal ticket to an authenticated peer Hub (bound by ServersModule). */
export interface ClusterPeerTerminal {
  issuePeerTicket(peerHubId: string, rawBody: unknown): Promise<TerminalTicketResponse>;
}

export const CLUSTER_PEER_TERMINAL = Symbol('CLUSTER_PEER_TERMINAL');

/**
 * The NVR recording cluster (events/replication/cluster.ts), bound by the recording runtime.
 * Generic cluster coordination reads its status and forwards node changes to it when present.
 */
export const RECORDING_CLUSTER = Symbol('RECORDING_CLUSTER');
