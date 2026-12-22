/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

export type DiscoveryProtocol =
  'zeroconf' | 'ssdp' | 'dhcp' | 'bluetooth' | 'usb' | 'mqtt' | 'homekit' | 'matter';

export type DiscoveryStatus = 'discovered' | 'in_progress' | 'configured' | 'ignored';

export type DurableIdentityKind =
  'mac' | 'uuid' | 'usb' | 'net' | 'mqtt' | 'hap' | 'matter' | 'mdns';

export interface DurableIdentity {
  readonly kind: DurableIdentityKind;
  readonly value: string;
}

/**
 * Why this Hub will not add a discovered device (Phase 78 §51). Sticky for a candidate: a later
 * advertisement with different metadata cannot clear it.
 */
export interface DiscoveryAdmission {
  readonly status: 'refused';
  readonly reason: 'camera_workload_unsupported';
  /** Kinds of protocol evidence that identified the workload. */
  readonly signals: readonly string[];
  /** Cluster Hub that can own the device instead, when exactly one serves it. */
  readonly delegateTo?: string;
}

/** Decides admission from a candidate's protocol facts; undefined admits it. */
export type DiscoveryAdmissionPolicy = (
  candidate: DiscoveredCandidate,
) => DiscoveryAdmission | undefined;

/** Thrown when a flow or commissioning session targets a refused candidate. */
export class DiscoveryAdmissionError extends Error {
  constructor(readonly admission: DiscoveryAdmission) {
    super(admission.reason);
    this.name = 'DiscoveryAdmissionError';
  }
}

export interface DiscoveredCandidate {
  readonly id: string;
  readonly domain: string;
  readonly name: string;
  readonly protocol: DiscoveryProtocol;
  readonly secondaryProtocols: readonly DiscoveryProtocol[];
  readonly status: DiscoveryStatus;
  readonly authenticated: false;
  readonly addresses: readonly string[];
  readonly port?: number;
  readonly durableIdentities: readonly DurableIdentity[];
  readonly details: Readonly<Record<string, unknown>>;
  readonly discoveredAt: number;
  readonly updatedAt: number;
  readonly ttlMs?: number;
  readonly expiresAt?: number;
  readonly flowId?: string;
  readonly admission?: DiscoveryAdmission;
  /** The client that reported it, while the hub has not seen it itself. */
  readonly reportedBy?: string;
}

export interface DiscoveryAdvertisementInput {
  readonly protocol: DiscoveryProtocol;
  readonly domain?: string;
  readonly name?: string;
  readonly mac?: string;
  readonly uuid?: string;
  readonly host?: string;
  readonly port?: number;
  readonly addresses?: readonly string[];
  readonly ttlMs?: number;
  readonly usb?: {
    readonly vid: string;
    readonly pid: string;
    readonly serialNumber?: string;
    readonly description?: string;
    readonly manufacturer?: string;
  };
  readonly mqttTopic?: string;
  readonly details?: Readonly<Record<string, unknown>>;
  /**
   * The client that heard it when the hub did not. Such a report can add a device to the list, and
   * never changes one that the hub has seen itself or that somebody has set up.
   */
  readonly reportedBy?: string;
}

export interface ZeroconfMatcherRule {
  readonly type: string;
  readonly name?: string;
  readonly properties?: Readonly<Record<string, string>>;
}

export interface SsdpMatcherRule {
  readonly manufacturer?: string;
  readonly modelName?: string;
  readonly modelDescription?: string;
  readonly manufacturerURL?: string;
  readonly deviceType?: string;
  readonly st?: string;
  readonly nt?: string;
  readonly [key: string]: string | undefined;
}

export interface DhcpMatcherRule {
  readonly macaddress?: string;
  readonly hostname?: string;
}

export interface BluetoothMatcherRule {
  readonly local_name?: string;
  readonly manufacturer_id?: number;
  readonly service_uuid?: string;
  readonly service_data_uuid?: string;
  readonly manufacturer_data_start?: readonly number[];
  readonly connectable?: boolean;
}

export interface UsbMatcherRule {
  readonly vid?: string;
  readonly pid?: string;
  readonly description?: string;
  readonly manufacturer?: string;
}

export interface HomeKitMatcherRule {
  readonly models?: readonly string[];
  readonly alwaysDiscover?: boolean;
}

export interface DiscoveryMatcherRule {
  readonly domain: string;
  readonly zeroconf?: readonly (string | ZeroconfMatcherRule)[];
  readonly ssdp?: readonly SsdpMatcherRule[];
  readonly dhcp?: readonly DhcpMatcherRule[];
  readonly bluetooth?: readonly BluetoothMatcherRule[];
  readonly usb?: readonly UsbMatcherRule[];
  readonly mqtt?: readonly string[];
  readonly homekit?: HomeKitMatcherRule;
}

export interface DiscoveryFilter {
  readonly status?: DiscoveryStatus;
  readonly domain?: string;
  readonly protocol?: DiscoveryProtocol;
}
