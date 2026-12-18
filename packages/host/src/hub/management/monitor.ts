/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import WebSocket from 'ws';
import type { DesktopHubSessionManager } from '../../hub-session.js';
import type { NativeEvent } from '../../types.js';
import { hubConnLog } from '../../logging/logger.js';
import { isRecord } from '@haus/core/record';

/** WSS carries invalidations only. One queued refresh, bounded retry and a slow
 * heads check recover lost events or expiration without replaying a mutation. */
export class HubMonitor {
  private timer?: NodeJS.Timeout;
  private socket?: WebSocket;
  private polling = false;
  private dirty = false;
  private retryAt = 0;
  private lastRead = 0;
  private generation = 0;
  failures = 0;
  constructor(
    private readonly manager: Pick<
      DesktopHubSessionManager,
      'bearer' | 'embedded' | 'status' | 'reconnect'
    >,
    private readonly emit: (event: NativeEvent) => void,
    private readonly refresh: () => Promise<void>,
    private readonly recovered: () => Promise<void>,
    private readonly name: () => string,
  ) {}

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => {
      if (
        this.manager.status === 'connected' &&
        this.manager.embedded &&
        !this.socket &&
        Date.now() >= this.retryAt
      )
        this.subscribe();
      if (this.socket?.readyState !== WebSocket.OPEN || Date.now() - this.lastRead >= 30000)
        void this.tick();
    }, 2000);
    this.timer.unref();
    if (this.manager.embedded && this.manager.status === 'connected') this.subscribe();
  }
  stop() {
    ++this.generation;
    clearInterval(this.timer);
    this.timer = undefined;
    this.socket?.terminate();
    this.socket = undefined;
    this.failures = this.retryAt = this.lastRead = 0;
    this.dirty = false;
  }
  private subscribe() {
    const auth = this.manager.bearer(),
      transport = this.manager.embedded;
    if (!transport || !auth || transport.origin !== auth.url) return;
    const url = new URL('/api/live', auth.url);
    url.protocol = 'wss:';
    const socket = new WebSocket(url, {
      agent: transport.agent,
      headers: { Authorization: 'Bearer ' + auth.token },
      handshakeTimeout: 8000,
      perMessageDeflate: false,
      followRedirects: false,
      maxPayload: 2048,
    });
    this.socket = socket;
    socket.on('open', () => {
      if (socket === this.socket) void this.tick(true);
    });
    socket.on('message', (data) => {
      if (socket !== this.socket) return;
      try {
        const v: unknown = JSON.parse(data.toString());
        if (!isRecord(v) || typeof v.topic !== 'string') return socket.terminate();
        if (v.topic === 'pairing' || v.topic === 'sync')
          this.emit({
            type: 'ha-event',
            event: { event_type: 'persistent_notifications_updated', data: {} },
          });
        if (v.topic !== 'actions')
          void this.tick(v.topic === 'capabilities' || v.type === 'sync.resync');
      } catch {
        socket.terminate();
      }
    });
    socket.on('error', () => socket.terminate());
    socket.on('close', () => {
      if (this.socket !== socket) return;
      this.socket = undefined;
      this.retryAt = Date.now() + 15000;
    });
  }
  private async tick(force = false): Promise<void> {
    if (!this.manager.bearer() || !this.timer) return;
    if (this.polling) {
      this.dirty = true;
      return;
    }
    const generation = this.generation;
    this.polling = true;
    try {
      const recovered = this.manager.status === 'disconnected' || this.failures > 0 || force;
      if (this.manager.status === 'disconnected' && !(await this.manager.reconnect())) return;
      if (this.manager.status !== 'connected' || generation !== this.generation) return;
      if (recovered) await this.recovered();
      await this.refresh();
      if (generation !== this.generation) return;
      this.lastRead = Date.now();
      if (this.failures >= 3) this.emit({ type: 'connection', status: 'connected' });
      this.failures = 0;
    } catch (error) {
      if (generation === this.generation && ++this.failures === 3) {
        hubConnLog.warnThrottled(
          'hub-reconnecting',
          'Lost connection to ' + this.name(),
          15000,
          error,
        );
        this.emit({ type: 'connection', status: 'reconnecting' });
      }
    } finally {
      this.polling = false;
      if (this.dirty && generation === this.generation) {
        this.dirty = false;
        void this.tick(true);
      }
    }
  }
}
