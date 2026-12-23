/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/** A home that the stand-in has, in the shapes that the hub answers with. */
const capability = (id: string, operations: readonly string[] = ['read'], more: object = {}) => ({
  id,
  kind: 'numeric',
  operations,
  ...more,
});
const SWITCH = capability('on_off', ['read', 'turn_on', 'turn_off']);
const SET = ['read', 'set'];

const device = (
  id: string,
  name: string,
  roomId: string,
  category: string,
  capabilities: readonly object[],
  more: object = {},
) => ({
  id,
  name,
  roomId,
  category,
  availability: 'online',
  endpoints: [{ id: `ep_${id}`, name, availability: 'online', capabilities }],
  ...more,
});

export const makeHome = () => ({
  rooms: [
    { id: 'living', name: 'Living room' },
    { id: 'hall', name: 'Hall <b>& stairs</b>' },
    { id: 'attic', name: 'Attic' },
  ],
  scenes: [
    { id: 'evening', name: 'Evening', roomId: 'living' },
    { id: 'away', name: 'Everybody away' },
  ],
  devices: [
    device('lamp', 'Corner lamp', 'living', 'lighting', [
      SWITCH,
      capability('brightness', SET),
      capability('color_temp', SET),
    ]),
    device('plug', 'Coffee machine', 'living', 'power', [SWITCH]),
    device('blind', 'Window blind', 'living', 'covers', [capability('position', SET)], {
      deviceType: 'blind',
    }),
    device('garage', 'Garage door', 'hall', 'covers', [
      capability('position', SET, { deviceClass: 'garage' }),
    ]),
    device('lock', 'Front door', 'hall', 'security', [
      capability('lock', ['read', 'lock', 'unlock']),
    ]),
    device('air', 'Air', 'living', 'environmental_sensors', [
      capability('temperature'),
      capability('humidity'),
    ]),
    device('far', 'Garden light', 'hall', 'lighting', [SWITCH], {
      endpoints: [
        { id: 'ep_far', name: 'Garden light', availability: 'offline', capabilities: [SWITCH] },
      ],
    }),
    device('siren', 'Siren', 'hall', 'security', [SWITCH]),
    ...Array.from({ length: 14 }, (_, index) =>
      device(`spot${index + 1}`, `Ceiling light ${index + 1}`, 'hall', 'lighting', [SWITCH]),
    ),
  ],
  states: {
    ep_lamp: { on_off: true, brightness: 128 },
    ep_plug: { on_off: false },
    ep_blind: { position: 40 },
    ep_garage: { position: 0 },
    ep_lock: { lock: 'locked' },
    ep_air: { temperature: 21.46, humidity: 47.8 },
    ep_far: { on_off: true },
    ep_siren: { on_off: false },
  } as Record<string, Record<string, unknown>>,
});

/** What the hub knows after a command, in the way that its adapters say it. */
export function obey(home: ReturnType<typeof makeHome>, body: Readonly<Record<string, unknown>>) {
  const state = (home.states[String(body.endpointId)] ??= {});
  const parameters = Object(body.parameters);
  if (body.command === 'turn_on') Object.assign(state, { on_off: true }, parameters);
  else if (body.command === 'turn_off') state.on_off = false;
  else state[String(body.capability)] = parameters.value;
}
