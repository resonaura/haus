/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { HausMqttClient } from '@haus/mqtt';

export interface LampOptions {
  readonly dims?: boolean;
  /** What its topics start with, and what it is called. */
  readonly topic?: string;
  readonly name?: string;
}

/** A lamp on the broker of a hub, which does what it is told and says how it is. */
export class Lamp {
  /** What it was told, in order. */
  readonly heard: string[] = [];
  /** The brightness that it was told, from 0 to 255, in order. */
  readonly levels: number[] = [];
  /** A lamp that does nothing and says nothing, as one behind a switch on the wall. */
  deaf = false;

  private constructor(
    private readonly client: HausMqttClient,
    private readonly topic: string,
  ) {}

  static async plugIn(
    port: number,
    { dims = false, topic = 'desk', name = 'Desk lamp' }: LampOptions = {},
  ): Promise<Lamp> {
    const client = new HausMqttClient({ host: '127.0.0.1', port, allowAnonymous: true });
    await client.connect({ reconnectPeriod: 0 });
    const lamp = new Lamp(client, topic);
    await client.subscribe(`${topic}/set`, ({ payload }) => {
      const { state, brightness } = JSON.parse(payload) as { state: string; brightness?: number };
      lamp.heard.push(state);
      if (brightness !== undefined) lamp.levels.push(brightness);
      if (!lamp.deaf) void lamp.say(state, brightness);
    });
    await client.publish({
      topic: `homeassistant/light/${topic}/config`,
      payload: JSON.stringify({
        schema: 'json',
        unique_id: `${topic}_lamp`,
        name,
        command_topic: `${topic}/set`,
        state_topic: `${topic}/state`,
        availability_topic: `${topic}/status`,
        ...(dims ? { brightness: true, supported_color_modes: ['brightness'] } : {}),
        device: { identifiers: [topic], name, manufacturer: 'Test' },
      }),
      qos: 1,
      retain: true,
    });
    await lamp.reach('online');
    await lamp.say('OFF');
    return lamp;
  }

  say(state: string, brightness?: number): Promise<unknown> {
    return Promise.resolve(
      this.client.publish({
        topic: `${this.topic}/state`,
        payload: JSON.stringify({ state, brightness }),
        qos: 1,
        retain: true,
      }),
    );
  }

  /** What a broker says of it when it comes and when it is gone. */
  reach(payload: 'offline' | 'online'): Promise<unknown> {
    return Promise.resolve(
      this.client.publish({ topic: `${this.topic}/status`, payload, qos: 1, retain: true }),
    );
  }

  unplug(): Promise<unknown> {
    return Promise.resolve(this.client.close());
  }
}
