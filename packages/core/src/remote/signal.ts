/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/** Protocols the foxyir firmware decodes (and, with a transmitter, encodes). */
export const IR_PROTOCOLS = [
  'nec',
  'samsung',
  'sony',
  'lg',
  'panasonic',
  'rc5',
  'rc6',
  'jvc',
] as const;
export type IrProtocol = (typeof IR_PROTOCOLS)[number];

export interface IrCode {
  readonly protocol: IrProtocol;
  readonly address: number;
  readonly command: number;
}

/** One reception published by the receiver; `seq` distinguishes repeated identical codes. */
export interface IrReception {
  readonly seq: number;
  readonly code: string;
  readonly at?: string;
}

const MAX_U32 = 0xffffffff;

function isProtocol(value: string): value is IrProtocol {
  return (IR_PROTOCOLS as readonly string[]).includes(value);
}

function parseHex(value: string): number | null {
  const match = /^0x([0-9a-f]{1,8})$/i.exec(value.trim());
  if (!match?.[1]) return null;
  const parsed = Number.parseInt(match[1], 16);
  return Number.isSafeInteger(parsed) && parsed >= 0 && parsed <= MAX_U32 ? parsed : null;
}

export function formatIrCode(code: IrCode): string {
  const hex = (value: number) => `0x${(value >>> 0).toString(16).toUpperCase()}`;
  return `${code.protocol}:${hex(code.address)}:${hex(code.command)}`;
}

/** Parses `protocol:0xADDR:0xCMD`; returns null for anything else. */
export function parseIrCode(raw: unknown): IrCode | null {
  if (typeof raw !== 'string') return null;
  const [protocol, address, command, ...rest] = raw.trim().toLowerCase().split(':');
  if (rest.length || !protocol || !address || !command || !isProtocol(protocol)) return null;
  const a = parseHex(address);
  const c = parseHex(command);
  return a === null || c === null ? null : { protocol, address: a, command: c };
}

/** Canonical spelling so equality survives hex-case or padding differences. */
export function normalizeIrCode(raw: unknown): string | null {
  const parsed = parseIrCode(raw);
  return parsed ? formatIrCode(parsed) : null;
}

/** Decodes the receiver sensor state (`{"seq":1,"code":"nec:0x4:0x8"}`) from the firmware. */
export function parseIrReception(state: unknown): IrReception | null {
  if (typeof state !== 'string' || state.length > 255) return null;
  let value: unknown;
  try {
    value = JSON.parse(state);
  } catch {
    return null;
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const seq = record.seq;
  const code = normalizeIrCode(record.code);
  if (typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq < 0 || !code) return null;
  return { seq, code };
}
