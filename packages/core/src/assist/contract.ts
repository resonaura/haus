/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/**
 * What a hub and a client that helps it say to each other. A phone or a computer that a person has
 * switched on for it takes small pieces of work that a hub could also do by itself, or could not
 * do from where it runs. The hub asks, checks what comes back and goes on without it. A helper
 * never holds a credential of the hub, never sends a command to a device and never decides.
 */

import { isRecord } from '../record.js';

/** The newest form of the messages below. A hub takes a helper that speaks its own or an older one. */
export const ASSIST_SCHEMA = 1;

/** Listen on the local network and say which devices announce themselves. Read only. */
export const ASSIST_TASKS = ['discovery.lan'] as const;
export type AssistTask = (typeof ASSIST_TASKS)[number];

export const ASSIST_SURFACES = ['phone', 'tablet', 'desktop', 'tv'] as const;
export type AssistSurface = (typeof ASSIST_SURFACES)[number];

/** The topic that says to helpers that there may be work. It says nothing about the work. */
export const ASSIST_TOPIC = 'assist';

export const ASSIST_LIMITS = {
  /** Work that waits or runs at one time. */
  jobs: 8,
  /** Clients that offer help at one time. */
  helpers: 16,
  /** What a helper may send back, as JSON. */
  outputBytes: 64 * 1024,
  /** An offer holds this long unless it is made again. */
  offerSeconds: 120,
  /** A piece of work belongs to a helper this long unless it says that it goes on. */
  leaseMs: 4_000,
  /** The hub goes on alone when nobody takes the work in this time. */
  pickupMs: 1_500,
  /** Below this charge a device that is not plugged in does not help. */
  battery: 0.2,
} as const;

export interface AssistConditions {
  /** `lan` is a network that the hub is reached on without the internet. */
  readonly network: 'lan' | 'other' | 'none';
  readonly charging: boolean;
  /** From 0 to 1; missing where a device has no battery. */
  readonly level?: number;
  /** The device saves power. */
  readonly saver: boolean;
}

export interface AssistOffer {
  readonly schema: number;
  readonly surface: AssistSurface;
  readonly tasks: readonly AssistTask[];
  readonly conditions: AssistConditions;
}

/** What a hub lets one client do for it, and until when. It holds for this client and home only. */
export interface AssistGrant {
  readonly schema: number;
  readonly homeId: string;
  readonly tasks: readonly AssistTask[];
  readonly expiresAt: number;
}

/** A piece of work that belongs to one helper until `leaseUntil`. */
export interface AssistJob {
  readonly jobId: string;
  readonly task: AssistTask;
  readonly schema: number;
  /** Goes up each time the work changes hands. What comes with an older number is not taken. */
  readonly fence: number;
  readonly leaseUntil: number;
  readonly endsAt: number;
  readonly payload: unknown;
}

export const ASSIST_REFUSALS = [
  'not_allowed',
  'schema_unsupported',
  'task_unsupported',
  'network_unsuitable',
  'power_low',
  'too_many_helpers',
  'grant_missing',
  'job_unknown',
  'lease_lost',
  'output_too_large',
  'output_invalid',
] as const;
export type AssistRefusal = (typeof ASSIST_REFUSALS)[number];

export type AssistOutcome =
  /** The hub took what the helper found. */
  | 'done'
  /** Nobody helped, or nobody in time. The hub went on alone. */
  | 'alone'
  /** What came back was not taken. */
  | 'refused';

export interface AssistHelperView {
  readonly clientId: string;
  readonly name: string;
  readonly surface: AssistSurface;
  readonly tasks: readonly AssistTask[];
  readonly expiresAt: number;
  readonly working: boolean;
  readonly done: number;
}

export interface AssistRecord {
  readonly at: number;
  readonly task: AssistTask;
  readonly outcome: AssistOutcome;
  /** Who did it, when somebody did. */
  readonly helper?: string;
  readonly reason?: AssistRefusal | 'nobody' | 'timeout' | 'released' | 'stopped';
  readonly ms: number;
  /** How many findings the hub took. */
  readonly count?: number;
}

export interface AssistStatus {
  /** Whether an administrator lets clients help this hub. */
  readonly allowed: boolean;
  /** Whether the one who asks may change `allowed` and remove helpers. */
  readonly manage: boolean;
  readonly tasks: readonly AssistTask[];
  readonly helpers: readonly AssistHelperView[];
  /** How many clients an administrator has stopped. They may help again when all are allowed anew. */
  readonly stopped: number;
  readonly recent: readonly AssistRecord[];
}

/** How a device helps, as the person who holds it sees it. */
export interface AssistHelperState {
  /** Missing until the hub was asked. A hub in firmware or from before this cannot be helped. */
  readonly supported?: boolean;
  /** Whether there is anything that this device can do. A browser cannot listen on a network. */
  readonly able: boolean;
  /** The person let this device help. */
  readonly enabled: boolean;
  readonly doing: 'nothing' | 'waiting' | 'working';
  /** Why it does not help although it may. */
  readonly paused?: AssistRefusal;
  /** What the hub says about its helpers. */
  readonly status?: AssistStatus;
}

/** What a page shows about helpers and lets a person decide. */
export interface AssistHelpersPort {
  subscribe(listener: () => void): () => void;
  getSnapshot(): AssistHelperState;
  refresh(): Promise<void>;
  setEnabled(enabled: boolean): Promise<void>;
  setAllowed(allowed: boolean): Promise<void>;
  remove(clientId: string): Promise<void>;
}

/** Why this device should not help now, or nothing when it may. Both sides ask the same question. */
export function unsuitable(
  task: AssistTask,
  conditions: AssistConditions,
): Extract<AssistRefusal, 'network_unsuitable' | 'power_low'> | undefined {
  if (task === 'discovery.lan' && conditions.network !== 'lan') return 'network_unsuitable';
  if (conditions.saver) return 'power_low';
  if (
    !conditions.charging &&
    conditions.level !== undefined &&
    conditions.level < ASSIST_LIMITS.battery
  )
    return 'power_low';
  return undefined;
}

const isTask = (value: unknown): value is AssistTask => ASSIST_TASKS.some((task) => task === value);

function parseConditions(value: unknown): AssistConditions | undefined {
  if (!isRecord(value)) return undefined;
  const { network, charging, level, saver } = value;
  if (network !== 'lan' && network !== 'other' && network !== 'none') return undefined;
  if (typeof charging !== 'boolean' || typeof saver !== 'boolean') return undefined;
  if (level === undefined) return { network, charging, saver };
  if (typeof level !== 'number' || !(level >= 0 && level <= 1)) return undefined;
  return { network, charging, saver, level };
}

/** An offer as it came over the network. Tasks that this side does not know are left out. */
export function parseAssistOffer(value: unknown): AssistOffer | undefined {
  if (!isRecord(value) || !Array.isArray(value.tasks) || value.tasks.length > 16) return undefined;
  const { schema } = value;
  if (typeof schema !== 'number' || !Number.isInteger(schema) || schema < 1) return undefined;
  const surface = ASSIST_SURFACES.find((known) => known === value.surface);
  const conditions = parseConditions(value.conditions);
  if (!surface || !conditions) return undefined;
  return { schema, surface, conditions, tasks: [...new Set(value.tasks.filter(isTask))] };
}

/** Work as it came from the hub. */
export function parseAssistJob(value: unknown): AssistJob | undefined {
  if (!isRecord(value)) return undefined;
  const { jobId, task, schema, fence, leaseUntil, endsAt, payload } = value;
  if (typeof jobId !== 'string' || !/^[\w-]{8,80}$/.test(jobId) || !isTask(task)) return undefined;
  if (
    typeof schema !== 'number' ||
    typeof fence !== 'number' ||
    typeof leaseUntil !== 'number' ||
    typeof endsAt !== 'number'
  )
    return undefined;
  return { jobId, task, schema, fence, leaseUntil, endsAt, payload };
}
