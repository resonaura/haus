/*
 * Haus — A thoughtful home
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import type { WebSocket } from 'ws';
import type { EndpointDeltaPacket } from '@haus/core';

/** Journal head of one sync stream, pushed so clients fetch changes instead of polling (§26.1). */
export interface LiveSyncHead {
  readonly stream: string;
  readonly nodeId: string;
  readonly epoch: number;
  readonly head: number;
}

export interface LivePublishOptions {
  readonly syncHeads?: readonly LiveSyncHead[];
  readonly stateChanges?: Record<string, Record<string, unknown>>;
  readonly stateDeltas?: Record<string, EndpointDeltaPacket>;
  readonly homeRevision?: number;
  readonly registryChanged?: boolean;
}

export interface LiveState {
  protocol: number;
  instance: string;
  sequence: number;
  topic: string;
  revision: string;
  homeRevision?: number;
  connected: boolean;
  sources?: unknown[];
  syncHeads?: readonly LiveSyncHead[];
  stateChanges?: Record<string, Record<string, unknown>>;
  stateDeltas?: Record<string, EndpointDeltaPacket>;
  registryChanged?: boolean;
}

export interface LiveClientMeta {
  readonly sessionId?: string;
  readonly clientId?: string;
}

export interface LiveService {
  publish(topic: string, options?: LivePublishOptions): void;
  getState(topic?: string, options?: LivePublishOptions): LiveState;
  setConnected(connected: boolean): void;
  setRevision(revision: string): void;
  setSourcesProvider(provider: () => unknown[]): void;
  authorize(header: string | undefined): boolean;
  resolveSession?(header: string | undefined): LiveClientMeta | undefined;
  addClient(socket: WebSocket, meta?: LiveClientMeta): void;
  removeClient(socket: WebSocket): void;
  disconnectSession?(clientId: string, sessionId?: string): void;
  getClientCount(): number;
}
