/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/**
 * What a person can do with a device from across the room or from the wrist: a few buttons and
 * steps, made of what the device and its hub can do now. Everything finer is for a phone.
 */

import { resolveLightCapabilities } from '@haus/core/optimistic';
import type { Snapshot } from '../../types.js';
import { deviceDisplayName } from '../device-name.js';
import { stripOutlets } from '../device-relationships.js';
import { resolveDeviceAppearance } from '../device-state.js';
import { availableAction, type DeviceIntent } from '../home/actions.js';
import { describeAccessory } from '../presentation.js';
import type { HausAccessory } from '../types.js';

/** A device as a person knows it: what it is called, how it is and whether it can be reached. */
export interface SimpleDevice {
  readonly id: string;
  readonly name: string;
  readonly accessory: HausAccessory;
  /** How it is, in words. */
  readonly state: string;
  readonly stateKey: string;
  readonly available: boolean;
  readonly active: boolean;
}

export function toSimpleDevice(item: HausAccessory, room?: string): SimpleDevice {
  const outlets = item.powerStrip ? stripOutlets(item) : [];
  const switched = outlets.filter((outlet) => outlet.state === 'on').length;
  const effective = item.powerStrip
    ? { ...item.state, state: switched ? 'on' : 'off' }
    : item.state;
  const available = item.availability === 'available';
  const state = item.powerStrip
    ? `${outlets.length} outlets · ${switched} on`
    : describeAccessory(item);
  const domain = item.primaryEntityId.split('.')[0];
  const fallback =
    item.category === 'network'
      ? [item.manufacturer, item.model]
          .filter(Boolean)
          .join(' ')
          .replace(/\beero\s+eero\b/gi, 'eero') || 'Router'
      : domain.charAt(0).toUpperCase() + domain.slice(1).replaceAll('_', ' ');
  return {
    id: item.primaryEntityId,
    name: deviceDisplayName(item.name, room, fallback),
    accessory: item,
    state,
    stateKey: `${effective.state}:${state}`,
    available,
    active: available && resolveDeviceAppearance(effective).active,
  };
}

export interface SimpleButton {
  readonly kind: 'button';
  readonly id: string;
  readonly label: string;
  readonly intent: DeviceIntent;
  readonly value?: unknown;
  /** Lets somebody in or lets something out. It is not for everybody who holds the remote. */
  readonly guarded?: boolean;
}

export interface SimpleStepper {
  readonly kind: 'stepper';
  readonly id: string;
  readonly label: string;
  readonly intent: DeviceIntent;
  readonly value: number;
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly unit: '%' | 'K' | '°';
  /** What the hub gets for a value that is shown. */
  readonly send?: (value: number) => unknown;
}

export interface SimpleChoice {
  readonly kind: 'choice';
  readonly id: string;
  readonly label: string;
  readonly intent: DeviceIntent;
  readonly value: string;
  readonly options: readonly { readonly value: string; readonly label: string }[];
}

export type SimpleControl = SimpleButton | SimpleStepper | SimpleChoice;

/** Covers that keep strangers out. Blinds and curtains are not among them. */
const ENTRANCES = new Set(['garage', 'door', 'gate']);
const CHOICES_AT_MOST = 6;

const number = (value: unknown, fallback: number): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : fallback;
const words = (value: unknown): readonly string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
const spoken = (value: string): string => {
  const text = value.replaceAll('_', ' ').trim();
  return text.charAt(0).toUpperCase() + text.slice(1);
};

/** Whether this would let somebody in: a lock that opens, a garage, a door, a gate. */
export function isGuarded(device: SimpleDevice, intent: DeviceIntent): boolean {
  if (intent === 'unlock') return true;
  if (intent !== 'open' && intent !== 'position' && intent !== 'toggle') return false;
  const { entity_id: id, attributes } = device.accessory.state;
  const kind = String(attributes.device_class ?? '');
  return id.startsWith('cover.') && ENTRANCES.has(kind);
}

export function simpleControls(device: SimpleDevice, snapshot: Snapshot): readonly SimpleControl[] {
  const { state: entity } = device.accessory;
  const { attributes: attrs } = entity;
  const { id } = device;
  const can = (intent: DeviceIntent, value?: unknown) =>
    Boolean(availableAction(snapshot, id, intent, value));
  const button = (intent: DeviceIntent, label: string, value?: unknown): readonly SimpleButton[] =>
    can(intent, value)
      ? [
          {
            kind: 'button',
            id: intent,
            label,
            intent,
            ...(value === undefined ? {} : { value }),
            ...(isGuarded(device, intent) ? { guarded: true } : {}),
          },
        ]
      : [];
  const stepper = (control: Omit<SimpleStepper, 'kind' | 'id'>): readonly SimpleStepper[] => {
    const { value, min, max, send = (next: number) => next } = control;
    return max > min && can(control.intent, send(value))
      ? [
          {
            kind: 'stepper',
            id: control.intent,
            ...control,
            value: Math.min(max, Math.max(min, value)),
          },
        ]
      : [];
  };
  const choice = (
    intent: DeviceIntent,
    label: string,
    value: string,
    options: readonly string[],
  ): readonly SimpleChoice[] => {
    const offered = options.slice(0, CHOICES_AT_MOST);
    return offered.length > 1 && can(intent, offered[0])
      ? [
          {
            kind: 'choice',
            id: intent,
            label,
            intent,
            value,
            options: offered.map((option) => ({ value: option, label: spoken(option) })),
          },
        ]
      : [];
  };
  const power = () => button('toggle', device.active ? 'Turn off' : 'Turn on');

  switch (id.split('.')[0]) {
    case 'light': {
      const caps = resolveLightCapabilities(entity, { services: snapshot.services });
      return [
        ...power(),
        ...(caps.canDim
          ? stepper({
              label: 'Brightness',
              intent: 'brightness',
              value: Math.round((number(attrs.brightness, 0) / 255) * 100),
              min: 0,
              max: 100,
              step: 10,
              unit: '%',
            })
          : []),
        ...(caps.canColorTemp
          ? stepper({
              label: 'Warmth',
              intent: 'temperature',
              value: number(
                attrs.color_temp_kelvin,
                Math.round((caps.minKelvin + caps.maxKelvin) / 2),
              ),
              min: caps.minKelvin,
              max: caps.maxKelvin,
              step: 250,
              unit: 'K',
            })
          : []),
      ];
    }
    case 'climate': {
      const [min, max] = [number(attrs.min_temp, 7), number(attrs.max_temp, 35)];
      const step = number(attrs.target_temp_step, 0.5);
      return [
        ...(entity.state === 'heat_cool'
          ? []
          : stepper({
              label: 'Target',
              intent: 'climate-temperature',
              value: number(attrs.temperature, number(attrs.current_temperature, 21)),
              min,
              max,
              step,
              unit: '°',
            })),
        ...choice('hvac-mode', 'Mode', entity.state, words(attrs.hvac_modes)),
      ];
    }
    case 'water_heater':
      return [
        ...stepper({
          label: 'Target',
          intent: 'water-temperature',
          value: number(attrs.temperature, number(attrs.min_temp, 40)),
          min: number(attrs.min_temp, 40),
          max: number(attrs.max_temp, 100),
          step: 5,
          unit: '°',
        }),
        ...choice('heater-mode', 'Mode', entity.state, words(attrs.operation_list)),
      ];
    case 'cover':
    case 'valve':
      return [
        ...button('open', 'Open'),
        ...button('stop', 'Stop'),
        ...button('close', 'Close'),
        ...(isGuarded(device, 'position') || typeof attrs.current_position !== 'number'
          ? []
          : stepper({
              label: 'Position',
              intent: 'position',
              value: attrs.current_position,
              min: 0,
              max: 100,
              step: 10,
              unit: '%',
            })),
      ];
    case 'media_player':
      return [
        ...button('play-pause', entity.state === 'playing' ? 'Pause' : 'Play'),
        ...button('media-previous', 'Previous'),
        ...button('media-next', 'Next'),
        ...power(),
        ...stepper({
          label: 'Volume',
          intent: 'volume',
          value: Math.round(number(attrs.volume_level, 0) * 100),
          min: 0,
          max: 100,
          step: 5,
          unit: '%',
          send: (next) => next / 100,
        }),
      ];
    case 'fan':
      return [
        ...power(),
        ...(typeof attrs.percentage === 'number'
          ? stepper({
              label: 'Speed',
              intent: 'percentage',
              value: attrs.percentage,
              min: 0,
              max: 100,
              step: Math.max(5, Math.round(number(attrs.percentage_step, 10))),
              unit: '%',
            })
          : []),
      ];
    case 'lock':
      return entity.state === 'locked' ? button('unlock', 'Unlock') : button('lock', 'Lock');
    case 'button':
    case 'input_button':
      return button('press', 'Press');
    case 'scene':
    case 'script':
      return button('run', 'Run');
    case 'select':
    case 'input_select':
      return choice('select', 'Option', entity.state, words(attrs.options));
    default:
      return power();
  }
}

/** What a press on a card does by itself. Nothing guarded ever happens without a question. */
export function quickControl(device: SimpleDevice, snapshot: Snapshot): SimpleButton | undefined {
  if (!device.available || device.accessory.powerStrip) return undefined;
  return simpleControls(device, snapshot).find(
    (control): control is SimpleButton =>
      control.kind === 'button' &&
      !control.guarded &&
      (['toggle', 'press', 'run', 'lock'].includes(control.intent) ||
        (control.intent === 'play-pause' && device.active)),
  );
}

/** What it does now, in as few words as fit on a card that is read from afar. */
export function glance(device: SimpleDevice): string {
  const { attributes, entity_id: id } = device.accessory.state;
  if (!device.active || device.accessory.lightGroup || !id.startsWith('light.'))
    return device.state;
  const { brightness } = attributes;
  return typeof brightness === 'number' ? `On, ${Math.round((brightness / 255) * 100)}%` : 'On';
}

/** The device that a card or a link stands for: a group moves all of its lights. */
export function controlTarget(device: SimpleDevice): string | readonly string[] {
  return device.accessory.lightGroup?.members.map((member) => member.primaryEntityId) ?? device.id;
}

export function formatStep({ unit }: Pick<SimpleStepper, 'unit'>, value: number): string {
  return unit === 'K' ? `${value} K` : `${Number(value.toFixed(1))}${unit}`;
}
