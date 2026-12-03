/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import type { IntercomMode, MediaActorContext } from '@haus/core/media';
import type { ActiveIntercomCall, HausIntercomCoordinator } from '@haus/media';
import {
  emergencyStopOwnedIntercomCalls,
  endOwnedIntercomCall,
  heartbeatOwnedIntercomCall,
  processAuthorizedIntercomUplink,
  setOwnedIntercomMuted,
  startOwnedIntercomCall,
  type CallOwnerRecord,
} from './media-intercom.js';
import type { HubMediaRuntimeBridge } from './media-runtime-bridge.js';

export interface MediaIntercomOpsDeps {
  readonly intercom: HausIntercomCoordinator;
  readonly callOwners: Map<string, CallOwnerRecord>;
  readonly runtimeBridge: HubMediaRuntimeBridge;
  readonly maxDestinations: number;
  readonly getHomeId: () => string;
  readonly publish: () => void;
}

/** Owner-authorized Intercom call lifecycle for the Hub media service, including route ducking. */
export class MediaIntercomOps {
  constructor(private readonly deps: MediaIntercomOpsDeps) {}

  private base() {
    return {
      intercom: this.deps.intercom,
      callOwners: this.deps.callOwners,
      authoritativeHomeId: this.deps.getHomeId(),
    };
  }

  start(input: {
    readonly actor: MediaActorContext;
    readonly clientSessionId?: string;
    readonly sourceEndpointId: string;
    readonly destinationIds: readonly string[];
    readonly mode: IntercomMode;
  }): ActiveIntercomCall {
    const call = startOwnedIntercomCall({
      ...this.base(),
      maxDestinations: this.deps.maxDestinations,
      ...input,
    });
    void this.deps.runtimeBridge.duckActiveRoutesForIntercom(14);
    void this.deps.runtimeBridge.prepareIntercomSenders(call);
    this.deps.publish();
    return call;
  }

  processPcmFrame(callId: string, micSamples: Float32Array, speakerReference?: Float32Array) {
    const ref =
      speakerReference ?? this.deps.runtimeBridge.collectFarEndEchoReference(micSamples.length);
    return this.deps.intercom.processAudioFrame(callId, micSamples, ref);
  }

  processUplinkAudio(input: {
    readonly callId: string;
    readonly actor: MediaActorContext;
    readonly micSamples: Float32Array;
    readonly speakerReference?: Float32Array;
  }) {
    return processAuthorizedIntercomUplink({
      ...input,
      ...this.base(),
      runtimeBridge: this.deps.runtimeBridge,
    });
  }

  heartbeat(callId: string, actor: MediaActorContext, pttPressed: boolean) {
    return heartbeatOwnedIntercomCall({ ...this.base(), callId, actor, pttPressed });
  }

  setMuted(callId: string, actor: MediaActorContext, muted: boolean) {
    return setOwnedIntercomMuted({ ...this.base(), callId, actor, muted });
  }

  end(callId: string, actor?: MediaActorContext): boolean {
    const ended = endOwnedIntercomCall({ ...this.base(), callId, actor });
    if (ended) {
      void this.deps.runtimeBridge.releaseIntercomSenders(callId);
      void this.deps.runtimeBridge.restoreDuckedRoutesAfterIntercom(
        this.deps.intercom.listActiveCalls(Date.now()).length,
      );
      this.deps.publish();
    }
    return ended;
  }

  emergencyStop(actor?: MediaActorContext): number {
    const callIds = [...this.deps.callOwners.keys()];
    const stopped = emergencyStopOwnedIntercomCalls({ ...this.base(), actor });
    for (const id of callIds) void this.deps.runtimeBridge.releaseIntercomSenders(id);
    void this.deps.runtimeBridge.restoreDuckedRoutesAfterIntercom(0);
    this.deps.publish();
    return stopped;
  }
}
