/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { Inject, Injectable, Logger, Optional, type OnModuleDestroy } from '@nestjs/common';
import {
  ASSIST_TASKS,
  ASSIST_TOPIC,
  AssistCoordinator,
  listeningOrder,
  listenRequest,
  parseListenReport,
  sightingAdvertisement,
  type AssistClient,
  type AssistGrant,
  type AssistJob,
  type AssistOffer,
  type AssistStatus,
  type Refused,
} from '@haus/core/assist';
import type { DiscoveryAdvertisementInput } from '@haus/core';
import { HubAuthService } from '../auth/service.js';
import { HUB_AUTH_SERVICE } from '../auth/tokens.js';
import { CLUSTER_TRANSFER_MANAGER, type ClusterTransferManager } from '../cluster/transfer.js';
import { STANDALONE_HOME_SERVICE, type StandaloneHomeService } from '../home/home.service.js';
import { LIVE_SERVICE } from '../live/tokens.js';
import type { LiveService } from '../live/types.js';

/** What a helper needs beyond the listening itself: to be told, to connect and to answer. */
const ANSWER_MS = 3_500;

/**
 * Clients that help this hub (`@haus/core/assist`). Off until an administrator allows it. The hub
 * keeps only that decision; who helps and what they do is gone after a restart.
 */
@Injectable()
export class AssistService implements OnModuleDestroy {
  private readonly logger = new Logger(AssistService.name);
  private readonly coordinator: AssistCoordinator;
  private readonly announce: () => void;
  private readonly unsubscribe?: () => void;
  /** When a helper last listened for a service. A phone has no time for all of them at once. */
  private readonly heardAt = new Map<string, number>();
  private loaded?: Promise<void>;

  constructor(
    @Optional() @Inject(LIVE_SERVICE) live?: LiveService,
    @Optional() @Inject(HUB_AUTH_SERVICE) auth?: HubAuthService,
    @Optional()
    @Inject(STANDALONE_HOME_SERVICE)
    private readonly home?: StandaloneHomeService,
    @Optional()
    @Inject(CLUSTER_TRANSFER_MANAGER)
    private readonly transfer?: ClusterTransferManager,
  ) {
    this.announce = () => live?.publish(ASSIST_TOPIC);
    this.coordinator = new AssistCoordinator({ announce: this.announce });
    this.unsubscribe = auth?.onClientRevoked?.((clientId) => this.coordinator.withdraw(clientId));
  }

  onModuleDestroy(): void {
    this.unsubscribe?.();
    this.coordinator.close();
  }

  async status(manage: boolean): Promise<AssistStatus> {
    await this.ready();
    return {
      allowed: this.coordinator.isAllowed,
      manage,
      tasks: ASSIST_TASKS,
      helpers: this.coordinator.helperViews(),
      stopped: this.coordinator.stoppedClients.length,
      recent: this.coordinator.recent(),
    };
  }

  /** Also lets those help again that an administrator had stopped one by one. */
  async allow(allowed: boolean): Promise<void> {
    this.transfer?.assertNotFenced();
    await this.ready();
    await this.keep(allowed, []);
    this.coordinator.allow(allowed);
    this.announce();
    this.logger.log(allowed ? 'Clients may help this hub' : 'Clients no longer help this hub');
  }

  async offer(client: AssistClient, offer: AssistOffer): Promise<AssistGrant | Refused> {
    await this.ready();
    return this.coordinator.offer(client, offer);
  }

  /** An administrator does not want help from this client, also not after a restart. */
  async stop(clientId: string): Promise<void> {
    this.transfer?.assertNotFenced();
    await this.ready();
    this.coordinator.stop(clientId);
    await this.keep(this.coordinator.isAllowed, this.coordinator.stoppedClients);
    this.announce();
  }

  withdraw(clientId: string): void {
    this.coordinator.withdraw(clientId);
  }

  async claim(clientId: string): Promise<AssistJob | Refused | undefined> {
    await this.ready();
    return this.coordinator.claim(clientId);
  }

  async renew(clientId: string, jobId: string, fence: number): Promise<AssistJob | Refused> {
    await this.ready();
    return this.coordinator.renew(clientId, jobId, fence);
  }

  async release(clientId: string, jobId: string, fence: number): Promise<Refused | undefined> {
    await this.ready();
    return this.coordinator.release(clientId, jobId, fence);
  }

  async complete(
    clientId: string,
    jobId: string,
    fence: number,
    output: unknown,
  ): Promise<Refused | { readonly count: number }> {
    await this.ready();
    const result = this.coordinator.complete(clientId, jobId, fence, output);
    if ('refused' in result) this.logger.warn(`Output of a helper not taken: ${result.refused}`);
    return result;
  }

  /** What helpers hear on the network that they share with devices. Empty when nobody helps. */
  async listen(
    serviceTypes: Iterable<string>,
    listenMs: number,
  ): Promise<readonly DiscoveryAdvertisementInput[]> {
    await this.ready();
    const request = listenRequest(listeningOrder(serviceTypes, this.heardAt), listenMs);
    if (request.serviceTypes.length === 0) return [];
    const answer = await this.coordinator.request({
      task: 'discovery.lan',
      key: 'discovery.lan',
      payload: request,
      timeoutMs: request.listenMs + ANSWER_MS,
      accept: (output, helper) => {
        const report = parseListenReport(output, request);
        for (const type of report?.covered ?? []) this.heardAt.set(type, Date.now());
        return report?.sightings.map((sighting) =>
          sightingAdvertisement(sighting, helper.clientId),
        );
      },
      count: (found) => found.length,
    });
    return answer.outcome === 'done' ? answer.value : [];
  }

  /**
   * Reads the decision once. A hub that handed its home to another one lets go of every helper:
   * the other hub has its own.
   */
  private async ready(): Promise<void> {
    this.loaded ??= this.load().catch((error: unknown) => {
      this.loaded = undefined;
      throw error;
    });
    await this.loaded;
    if (this.transfer?.isFenced() && this.coordinator.isAllowed) this.coordinator.close();
  }

  private async keep(allowed: boolean, stopped: readonly string[]): Promise<void> {
    await this.home?.getPersistence().save('assist', 'settings', { allowed, stopped });
  }

  private async load(): Promise<void> {
    const rows = await this.home
      ?.getPersistence()
      .listByKind<{ allowed?: unknown; stopped?: unknown }>('assist', ['settings']);
    const settings = rows?.[0]?.value;
    if (settings?.allowed !== true) return;
    const stopped = Array.isArray(settings.stopped) ? settings.stopped : [];
    this.coordinator.allow(
      true,
      stopped.filter((clientId): clientId is string => typeof clientId === 'string'),
    );
  }
}
