/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

export interface PickedTextFile {
  readonly name: string;
  readonly text: string;
  readonly byteLength: number;
}

export interface PickTextFileOptions {
  readonly prompt: string;
  readonly maxBytes: number;
  readonly maxBytesError: string;
}

export type PickTextFileFn = (options: PickTextFileOptions) => Promise<PickedTextFile | null>;
