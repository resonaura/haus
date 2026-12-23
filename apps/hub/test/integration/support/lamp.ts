/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { HausMqttClient } from '@haus/mqtt';

/** A lamp on the broker of a hub, which does what it is told and says how it is. */
export class Lamp {
  /** What it was told, in order. */
  readonly heard: string[] = [];
  /** A lamp that does nothing and says nothing, as one behind a switch on the wall. */
  deaf = false;

  private constructor(private readonly client: HausMqttClient) {}

  static async plugIn(port: number): Promise<Lamp> {
    const client = new HausMqttClient({ host: '127.0.0.1', port, allowAnonymous: true });
    await client.connect({ reconnectPeriod: 0 });
    const lamp = new Lamp(client);
    await client.subscribe('desk/set', ({ payload }) => {
      const { state } = JSON.parse(payload) as { state: string };
      lamp.heard.push(state);
      if (!lamp.deaf) void lamp.say(state);
    });
    await client.publish({
      topic: 'homeassistant/light/desk/config',
      payload: JSON.stringify({
        schema: 'json',
        unique_id: 'desk_lamp',
        name: 'Desk lamp',
        command_topic: 'desk/set',
        state_topic: 'desk/state',
        device: { identifiers: ['desk'], name: 'Desk lamp', manufacturer: 'Test' },
      }),
      qos: 1,
      retain: true,
    });
    await lamp.say('OFF');
    return lamp;
  }

  say(state: string): Promise<unknown> {
    return Promise.resolve(
      this.client.publish({
        topic: 'desk/state',
        payload: JSON.stringify({ state }),
        qos: 1,
        retain: true,
      }),
    );
  }

  unplug(): Promise<unknown> {
    return Promise.resolve(this.client.close());
  }
}
