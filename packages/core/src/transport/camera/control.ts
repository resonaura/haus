/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

export type CameraControlIntent =
  'toggle' | 'press' | 'select' | 'value' | 'brightness' | 'color' | 'temperature' | 'effect';

interface CameraControlBase {
  readonly id: string;
  readonly label: string;
  readonly disabled: boolean;
  readonly valueText: string;
  readonly role?: 'spotlight';
}

export type CameraControl = CameraControlBase &
  (
    | { readonly kind: 'readonly' }
    | { readonly kind: 'switch'; readonly checked: boolean }
    | { readonly kind: 'button' }
    | { readonly kind: 'select'; readonly options: readonly string[] }
    | {
        readonly kind: 'number';
        readonly value?: number;
        readonly min: number;
        readonly max: number;
        readonly step: number;
        readonly unit: string;
      }
    | {
        readonly kind: 'light';
        readonly checked: boolean;
        readonly canToggle: boolean;
        readonly brightness?: number;
        readonly rgb: readonly [number, number, number];
        readonly hue: number;
        readonly saturation: number;
        readonly canColor: boolean;
        readonly canTemperature: boolean;
        readonly kelvin?: number;
        readonly minKelvin: number;
        readonly maxKelvin: number;
        readonly effects: readonly string[];
        readonly effect?: string;
      }
  );
