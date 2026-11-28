/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

export interface CameraTalkSession {
  readonly closed: Promise<void>;
  readonly stop: () => void;
  readonly level: () => number;
}

/** Capture and transport belong to the host; UI owns the visible, cancellable session. */
export interface CameraTalkPort {
  open(signal: AbortSignal): Promise<CameraTalkSession>;
}

export interface CameraTalkTransport {
  start(): Promise<void>;
  write(bytes: Uint8Array): Promise<void> | void;
  stop(): Promise<void> | void;
}
