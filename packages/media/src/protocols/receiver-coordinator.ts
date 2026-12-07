/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import {
  arbitrateReceiverSession,
  authorizeMediaAction,
  classifyIpOrHost,
  resolveInterruptionRestoration,
  resolveReceiverTargetChannels,
  type ActiveReceiverSessionSnapshot,
  type ArbitrationDecision,
  type HubMediaReceiverConfig,
  type IncomingSessionPriority,
  type InterruptionRestoreTicket,
  type MediaActorContext,
  type MediaProtocolId,
} from '@haus/core/media';
import { HausMediaTransportServer, type HausMediaWireFrame } from '../transport/index.js';
import {
  AirPlayRtspControlServer,
  buildAirPlayReceiverAdvertisements,
  buildAppleHomeAirPlayAccessoryDescriptor,
  loadOrCreateAirPlayIdentityKeypair,
  type AirPlayRtpFrame,
} from './airplay.js';
import {
  CastV2DevReceiverServer,
  createOpenScreenDeveloperReceiverIdentity,
  type OpenScreenReceiverIdentity,
} from './cast.js';
import { DlnaMediaRendererServer, DlnaSsdpResponder } from './dlna.js';
import { FCastReceiverServer } from './fcast.js';

export interface MdnsServiceRecord {
  readonly name: string;
  readonly type: string;
  readonly port: number;
  readonly txt?: Readonly<Record<string, string>>;
}

export interface MdnsServicePublisher {
  publishServices(records: readonly MdnsServiceRecord[]): Promise<void> | void;
  unpublishAll(): Promise<void> | void;
}

export interface ActiveProtocolPortBindings {
  readonly hausNativePort?: number;
  readonly fcastPort?: number;
  readonly dlnaPort?: number;
  readonly dlnaDescriptionUrl?: string;
  readonly airplayPort?: number;
  readonly castPort?: number;
  readonly castTrust?: 'experimental-dev-cert';
}

export interface ReceiverCoordinatorStatus {
  readonly hubId: string;
  readonly friendlyName: string;
  readonly running: boolean;
  readonly enabledProtocols: readonly MediaProtocolId[];
  readonly bindings: ActiveProtocolPortBindings;
  readonly activeSession?: ActiveReceiverSessionSnapshot;
  readonly pendingRestoreTicket?: InterruptionRestoreTicket;
  readonly airplayPublicKeyHex: string;
  readonly appleHomeReady: boolean;
  readonly appleHomeDescriptor?: ReturnType<typeof buildAppleHomeAirPlayAccessoryDescriptor>;
}

/**
 * Coordinates all receiver protocols (`haus-native`, `fcast`, `dlna`, `airplay2`/`airplay1`,
 * Open Screen `cast` dev-cert, physical DAC output, and Intercom) on a single Haus Hub:
 * - Prevents port collisions & duplicate identities.
 * - Keeps human-friendly Hub names separate from immutable technical `hubId` / Ed25519 keys.
 * - Arbitrates competing sessions (ducking/pausing/restoring music during Intercom or announcements).
 */
export class HubReceiverCoordinator {
  private config: HubMediaReceiverConfig;
  private readonly airplayKeys: { readonly publicKeyHex: string; readonly privateKeyPem: string };
  private readonly castDevIdentity: OpenScreenReceiverIdentity;
  private hausServer?: HausMediaTransportServer;
  private fcastServer?: FCastReceiverServer;
  private dlnaServer?: DlnaMediaRendererServer;
  private dlnaSsdp?: DlnaSsdpResponder;
  private airplayServer?: AirPlayRtspControlServer;
  private castServer?: CastV2DevReceiverServer;
  private bindings: ActiveProtocolPortBindings = {};
  private running = false;
  private activeSession?: ActiveReceiverSessionSnapshot;
  private restoreTicket?: InterruptionRestoreTicket;
  private volumePct: number;
  private readonly trustedDeviceIds = new Set<string>();

  constructor(
    initialConfig: HubMediaReceiverConfig,
    private readonly options: {
      readonly bindHost?: string;
      readonly allowPublicBind?: boolean;
      readonly allowWildcardBind?: boolean;
      readonly sharedSecret: string;
      readonly deviceMacId?: string;
      readonly persistedAirPlayPrivateKeyPem?: string;
      readonly ptpDaemonAvailable?: boolean;
      readonly enableSsdpMulticast?: boolean;
      readonly mdnsPublisher?: MdnsServicePublisher;
      readonly onAudioFrame?: (
        frame: HausMediaWireFrame,
        reply?: (out: Omit<HausMediaWireFrame, 'sequence'>) => void,
      ) => void;
      readonly onAirPlayAudioFrame?: (frame: AirPlayRtpFrame) => void;
      readonly onDecodedUrlAudioFrame?: (
        protocol: 'dlna' | 'fcast' | 'cast',
        pcm: Float32Array,
        frames?: number,
        sampleRate?: number,
        channels?: number,
      ) => void;
      readonly onVolumeChange?: (volumePct: number) => void;
    },
  ) {
    this.config = initialConfig;
    this.volumePct = initialConfig.defaultVolumePct;
    this.airplayKeys = loadOrCreateAirPlayIdentityKeypair(options.persistedAirPlayPrivateKeyPem);
    this.castDevIdentity = createOpenScreenDeveloperReceiverIdentity(`cast:${initialConfig.hubId}`);
  }

  getAirPlayPrivateKeyPem(): string {
    return this.airplayKeys.privateKeyPem;
  }

  addTrustedDevice(deviceId: string): void {
    this.trustedDeviceIds.add(deviceId);
  }

  async start(): Promise<ReceiverCoordinatorStatus> {
    await this.stop();
    if (!this.config.enabled || this.config.accessPolicy === 'disabled') {
      return this.status();
    }

    const bindHost = this.options.bindHost ?? '127.0.0.1';
    const hostClass = classifyIpOrHost(bindHost);
    if (
      (hostClass === 'public' ||
        hostClass === 'cloud-metadata' ||
        hostClass === 'link-local' ||
        hostClass === 'multicast') &&
      !this.options.allowPublicBind
    ) {
      throw new Error(`receiver_unsafe_bind_host:${hostClass}:${bindHost}`);
    }
    if (hostClass === 'unspecified' && !this.options.allowWildcardBind) {
      throw new Error(`receiver_wildcard_bind_disallowed:${bindHost}`);
    }
    const enabled = new Set(this.config.enabledProtocols);
    const nextBindings: {
      hausNativePort?: number;
      fcastPort?: number;
      dlnaPort?: number;
      dlnaDescriptionUrl?: string;
      airplayPort?: number;
      castPort?: number;
      castTrust?: 'experimental-dev-cert';
    } = {};

    if (enabled.has('haus-native')) {
      this.hausServer = new HausMediaTransportServer({
        sessionId: `hub-rx:${this.config.hubId}`,
        sharedSecret: this.options.sharedSecret,
        host: bindHost,
        port: 0,
        onFrame: (frame, reply) => this.options.onAudioFrame?.(frame, reply),
      });
      const bound = await this.hausServer.start();
      nextBindings.hausNativePort = bound.port;
    }

    const targetChannels = resolveReceiverTargetChannels(this.config);

    if (enabled.has('fcast')) {
      this.fcastServer = new FCastReceiverServer({
        host: bindHost,
        port: 0,
        outputChannels: targetChannels,
        onDecodedAudioFrame: (pcm, frames, sr, ch) =>
          this.options.onDecodedUrlAudioFrame?.('fcast', pcm, frames, sr, ch),
        onVolume: (vol0to1) => this.applyVolumePct(Math.round(vol0to1 * 100)),
      });
      const bound = await this.fcastServer.start();
      nextBindings.fcastPort = bound.port;
    }

    if (enabled.has('dlna')) {
      this.dlnaServer = new DlnaMediaRendererServer({
        udn: `haus-dmr-${this.config.hubId}`,
        friendlyName: this.config.friendlyName,
        host: bindHost,
        port: 0,
        outputChannels: targetChannels,
        onDecodedAudioFrame: (pcm, frames, sr, ch) =>
          this.options.onDecodedUrlAudioFrame?.('dlna', pcm, frames, sr, ch),
        onVolumeChange: (volPct) => this.applyVolumePct(volPct),
      });
      const bound = await this.dlnaServer.start();
      nextBindings.dlnaPort = bound.port;
      nextBindings.dlnaDescriptionUrl = bound.descriptionUrl;
      if (this.options.enableSsdpMulticast) {
        this.dlnaSsdp = new DlnaSsdpResponder({
          udn: `haus-dmr-${this.config.hubId}`,
          locationUrl: bound.descriptionUrl,
        });
        await this.dlnaSsdp.start().catch(() => undefined);
      }
    }

    if (enabled.has('airplay2') || enabled.has('airplay1')) {
      this.airplayServer = new AirPlayRtspControlServer({
        friendlyName: this.config.friendlyName,
        deviceMacId: this.options.deviceMacId ?? '02:48:41:55:53:01',
        category: this.config.airplayCategory,
        host: bindHost,
        port: 0,
        ed25519PrivateKeyPem: this.airplayKeys.privateKeyPem,
        requirePairVerify:
          this.config.accessPolicy === 'paired-devices' ||
          this.config.accessPolicy === 'pin-protected',
        onAudioFrame: (frame) => this.options.onAirPlayAudioFrame?.(frame),
        onVolumePct: (volPct) => this.applyVolumePct(volPct),
      });
      const bound = await this.airplayServer.start();
      nextBindings.airplayPort = bound.port;
    }

    if (enabled.has('cast')) {
      this.castServer = new CastV2DevReceiverServer({
        friendlyName: this.config.friendlyName,
        identity: this.castDevIdentity,
        outputChannels: targetChannels,
        onDecodedAudioFrame: (pcm, frames, sr, ch) =>
          this.options.onDecodedUrlAudioFrame?.('cast', pcm, frames, sr, ch),
        onVolume: (level) => this.applyVolumePct(Math.round(level * 100)),
      });
      const bound = await this.castServer.start(0, bindHost);
      nextBindings.castPort = bound.port;
      nextBindings.castTrust = this.castDevIdentity.trustClassification as 'experimental-dev-cert';
    }

    this.bindings = nextBindings;
    this.running = true;
    await this.publishMdnsAdvertisements();
    return this.status();
  }

  private async publishMdnsAdvertisements(): Promise<void> {
    if (!this.options.mdnsPublisher || !this.running) return;
    const records: MdnsServiceRecord[] = [];
    if (this.bindings.hausNativePort) {
      records.push({
        name: this.config.friendlyName,
        type: 'haus-audio',
        port: this.bindings.hausNativePort,
        txt: { hubId: this.config.hubId, name: this.config.friendlyName },
      });
    }
    if (this.bindings.fcastPort) {
      records.push({
        name: this.config.friendlyName,
        type: 'fcast',
        port: this.bindings.fcastPort,
        txt: { hubId: this.config.hubId },
      });
    }
    if (this.bindings.airplayPort) {
      const ap = buildAirPlayReceiverAdvertisements({
        hubId: this.config.hubId,
        friendlyName: this.config.friendlyName,
        category: this.config.airplayCategory,
        port: this.bindings.airplayPort,
        deviceMacId: this.options.deviceMacId ?? '02:48:41:55:53:01',
        ed25519PublicKeyHex: this.airplayKeys.publicKeyHex,
        ptpAvailable: Boolean(this.options.ptpDaemonAvailable),
        appleHomeEnabled: this.config.appleHomeEnabled,
        requiresPin: this.config.accessPolicy === 'pin-protected',
      });
      records.push(
        {
          name: ap.airplayService.name,
          type: 'airplay',
          port: ap.airplayService.port,
          txt: ap.airplayService.txt,
        },
        {
          name: ap.raopService.name,
          type: 'raop',
          port: ap.raopService.port,
          txt: ap.raopService.txt,
        },
      );
    }
    if (this.bindings.castPort) {
      records.push({
        name: this.config.friendlyName,
        type: 'googlecast',
        port: this.bindings.castPort,
        txt: {
          id: this.castDevIdentity.deviceUuid,
          md: 'Haus Open Screen Receiver',
          fn: this.config.friendlyName,
        },
      });
    }
    await this.options.mdnsPublisher.publishServices(records);
  }

  private applyVolumePct(requestedPct: number): void {
    const capped = Math.min(this.config.maxVolumePct, Math.max(0, requestedPct));
    this.volumePct = capped;
    if (this.activeSession) {
      this.activeSession = {
        ...this.activeSession,
        volumePct: capped,
        stateRevision: this.activeSession.stateRevision + 1,
      };
    }
    this.options.onVolumeChange?.(capped);
  }

  /**
   * Renames the Hub receiver without changing its `hubId`, pairing keys, or tearing down active streams.
   */
  renameFriendlyName(nextFriendlyName: string): void {
    const trimmed = nextFriendlyName.trim();
    if (!trimmed) return;
    this.config = { ...this.config, friendlyName: trimmed };
    void this.publishMdnsAdvertisements();
  }

  async reconfigure(nextConfig: HubMediaReceiverConfig): Promise<ReceiverCoordinatorStatus> {
    const channelsChanged =
      resolveReceiverTargetChannels(this.config) !== resolveReceiverTargetChannels(nextConfig);
    const protocolsChanged =
      JSON.stringify(this.config.enabledProtocols) !==
        JSON.stringify(nextConfig.enabledProtocols) ||
      this.config.enabled !== nextConfig.enabled ||
      channelsChanged;
    const nameChanged = this.config.friendlyName !== nextConfig.friendlyName;
    this.config = nextConfig;
    if (protocolsChanged) {
      return this.start();
    }
    if (nameChanged) {
      await this.publishMdnsAdvertisements();
    }
    return this.status();
  }

  requestSessionAdmission(input: {
    readonly sessionId: string;
    readonly actor: MediaActorContext;
    readonly protocol: MediaProtocolId;
    readonly priority: IncomingSessionPriority;
    readonly pinVerified?: boolean;
  }): {
    readonly admitted: boolean;
    readonly decision?: ArbitrationDecision;
    readonly reason?: string;
  } {
    const auth = authorizeMediaAction({
      actor: input.actor,
      targetHomeId: input.actor.homeId,
      targetDeviceId: `hub:${this.config.hubId}`,
      targetScope: 'home-existing',
      requiredPermission:
        input.priority === 'intercom' || input.priority === 'emergency'
          ? 'intercom:announce'
          : 'media:play',
      receiverPolicy: this.config.accessPolicy,
      trustedPairedDeviceIds: this.trustedDeviceIds,
      pinVerified: input.pinVerified,
    });
    if (!auth.allowed) {
      return { admitted: false, reason: auth.reason };
    }

    const decision = arbitrateReceiverSession({
      config: this.config,
      current: this.activeSession,
      incomingPriority: input.priority,
    });

    if (decision.action === 'reject' || decision.action === 'prompt-user') {
      return { admitted: false, decision, reason: decision.reason };
    }

    if ('restoreTicket' in decision && decision.restoreTicket) {
      this.restoreTicket = decision.restoreTicket;
      if (decision.action === 'accept-duck' && this.activeSession) {
        this.options.onVolumeChange?.(decision.attenuatedVolumePct);
      } else if (decision.action === 'accept-pause-current' && this.activeSession) {
        this.activeSession = { ...this.activeSession, state: 'paused' };
      }
    }

    if (decision.action === 'accept-replace') {
      this.activeSession = {
        sessionId: input.sessionId,
        ownerUserId: input.actor.userId,
        priority: input.priority,
        protocol: input.protocol,
        state: 'playing',
        volumePct: this.volumePct,
        stateRevision: 1,
      };
    }

    return { admitted: true, decision };
  }

  completeInterruption(): ReturnType<typeof resolveInterruptionRestoration> | undefined {
    if (!this.restoreTicket) return undefined;
    const ticket = this.restoreTicket;
    this.restoreTicket = undefined;
    const restoration = resolveInterruptionRestoration(ticket, this.activeSession);
    if (restoration.shouldRestoreVolume && restoration.targetVolumePct !== undefined) {
      this.volumePct = restoration.targetVolumePct;
      this.options.onVolumeChange?.(this.volumePct);
    }
    if (restoration.shouldResumePlayback && this.activeSession) {
      this.activeSession = { ...this.activeSession, state: 'playing' };
    }
    return restoration;
  }

  getAirPlayAdvertisements() {
    if (!this.bindings.airplayPort) return undefined;
    return buildAirPlayReceiverAdvertisements({
      hubId: this.config.hubId,
      friendlyName: this.config.friendlyName,
      category: this.config.airplayCategory,
      port: this.bindings.airplayPort,
      deviceMacId: this.options.deviceMacId ?? '02:48:41:55:53:01',
      ed25519PublicKeyHex: this.airplayKeys.publicKeyHex,
      ptpAvailable: Boolean(this.options.ptpDaemonAvailable),
      appleHomeEnabled: this.config.appleHomeEnabled,
      requiresPin: this.config.accessPolicy === 'pin-protected',
    });
  }

  status(): ReceiverCoordinatorStatus {
    return {
      hubId: this.config.hubId,
      friendlyName: this.config.friendlyName,
      running: this.running,
      enabledProtocols: this.config.enabledProtocols,
      bindings: this.bindings,
      ...(this.activeSession ? { activeSession: this.activeSession } : {}),
      ...(this.restoreTicket ? { pendingRestoreTicket: this.restoreTicket } : {}),
      airplayPublicKeyHex: this.airplayKeys.publicKeyHex,
      appleHomeReady:
        this.config.appleHomeEnabled &&
        Boolean(this.options.ptpDaemonAvailable) &&
        Boolean(this.bindings.airplayPort),
      ...(this.config.appleHomeEnabled
        ? {
            appleHomeDescriptor: buildAppleHomeAirPlayAccessoryDescriptor({
              hubId: this.config.hubId,
              friendlyName: this.config.friendlyName,
              deviceMacId: this.options.deviceMacId ?? '02:48:41:55:53:01',
              category: this.config.airplayCategory,
              ed25519PublicKeyHex: this.airplayKeys.publicKeyHex,
            }),
          }
        : {}),
    };
  }

  async stop(): Promise<void> {
    this.running = false;
    await Promise.all([
      this.options.mdnsPublisher?.unpublishAll(),
      this.dlnaSsdp?.stop(),
      this.castServer?.stop(),
      this.hausServer?.stop(),
      this.fcastServer?.stop(),
      this.dlnaServer?.stop(),
      this.airplayServer?.stop(),
    ]);
    this.dlnaSsdp = undefined;
    this.castServer = undefined;
    this.hausServer = undefined;
    this.fcastServer = undefined;
    this.dlnaServer = undefined;
    this.airplayServer = undefined;
    this.bindings = {};
  }
}
