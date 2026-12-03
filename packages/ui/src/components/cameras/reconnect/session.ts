/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import {
  parseCameraQrChallenge,
  parseCameraQrPoll,
  parseCameraQrState,
  type CameraReconnectInfo,
  type CameraReconnectRequest,
} from '@haus/core/transport';

export interface CameraQrGraphic {
  readonly size: number;
  readonly path: string;
}
export interface CameraReconnectPort {
  info(signal: AbortSignal): Promise<CameraReconnectInfo>;
  request(input: CameraReconnectRequest, signal: AbortSignal): Promise<unknown>;
  encodeQr(payload: string): CameraQrGraphic | undefined;
}
export interface CameraQrView {
  readonly phase: 'loading' | 'waiting' | 'retrying' | 'connected' | 'error';
  readonly region: string;
  readonly regions: readonly { readonly id: string; readonly name: string }[];
  readonly qr?: CameraQrGraphic;
  readonly message?: string;
}

export function cameraReconnectFailure(error: unknown): { message: string; retryable: boolean } {
  const text = error instanceof Error ? error.message : '';
  if (/invalid_camera_qr/.test(text))
    return {
      message: 'The camera bridge returned an invalid QR code. Refresh QR to try again.',
      retryable: false,
    };
  if (/administrator|\(40[13](?::|\))/i.test(text))
    return { message: 'A home administrator can reconnect this camera account.', retryable: false };
  if (/invalid_(?:qr_token|tuya_region)|camera_qr_unsupported/.test(text))
    return { message: 'Refresh QR or choose a supported account region.', retryable: false };
  if (/\(404|not_found|not found/i.test(text))
    return { message: 'Update Haus Hub or pair the camera bridge again.', retryable: false };
  return {
    message: 'Could not reach the camera bridge. Refresh QR to try again.',
    retryable: /502|503|504|timed? ?out|timeout|fetch failed|could not reach|unavailable/i.test(
      text,
    ),
  };
}

/** Owns an ephemeral challenge. Tokens and payloads never become public view state. */
export class CameraQrSession {
  private state: CameraQrView = { phase: 'loading', region: 'us', regions: [] };
  private readonly listeners = new Set<() => void>();
  private scope?: AbortController;
  private timer?: ReturnType<typeof setTimeout>;
  private token?: string;
  private failures = 0;
  constructor(
    private readonly port: CameraReconnectPort,
    private readonly connected: () => void | Promise<void>,
  ) {}
  snapshot = (): CameraQrView => this.state;
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  private set(patch: Partial<CameraQrView>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }
  close(): void {
    this.scope?.abort();
    clearTimeout(this.timer);
    this.token = undefined;
  }
  private active(scope: AbortController): boolean {
    return this.scope === scope && !scope.signal.aborted;
  }
  async open(region?: string): Promise<void> {
    this.close();
    const scope = (this.scope = new AbortController());
    this.failures = 0;
    this.set({
      phase: 'loading',
      qr: undefined,
      message: undefined,
      ...(region ? { region } : {}),
    });
    try {
      if (!region) {
        const login = parseCameraQrState(
          await this.port.request({ action: 'qr-state' }, scope.signal),
        );
        if (!this.active(scope)) return;
        this.set({ region: login.region || 'us', regions: login.regions });
        if (login.loggedIn) {
          await this.complete(scope);
          return;
        }
      }
      const challenge = parseCameraQrChallenge(
        await this.port.request({ action: 'qr-start', region: this.state.region }, scope.signal),
      );
      if (!this.active(scope)) return;
      const qr = this.port.encodeQr(challenge.qrPayload);
      if (!qr) throw Error('invalid_camera_qr_graphic');
      this.token = challenge.token;
      this.set({ phase: 'waiting', qr });
      this.schedule(scope);
    } catch (error) {
      if (this.active(scope))
        this.set({ phase: 'error', message: cameraReconnectFailure(error).message });
    }
  }
  private async complete(scope: AbortController): Promise<void> {
    this.token = undefined;
    this.set({ phase: 'connected', qr: undefined, message: undefined });
    try {
      await this.connected();
    } catch {
      if (this.active(scope))
        this.set({
          phase: 'error',
          message: 'Signed in, but the camera could not refresh. Try again.',
        });
      return;
    }
    if (this.active(scope)) this.close();
  }
  private schedule(scope: AbortController): void {
    if (this.active(scope)) this.timer = setTimeout(() => void this.poll(scope), 2000);
  }
  private async poll(scope: AbortController): Promise<void> {
    if (!this.active(scope) || !this.token) return;
    try {
      const poll = parseCameraQrPoll(
        await this.port.request({ action: 'qr-poll', token: this.token }, scope.signal),
      );
      if (!this.active(scope)) return;
      if (poll.loggedIn) {
        await this.complete(scope);
        return;
      }
      if (poll.error) {
        const saved = parseCameraQrState(
          await this.port.request({ action: 'qr-state' }, scope.signal),
        );
        if (!this.active(scope)) return;
        if (saved.loggedIn) {
          await this.complete(scope);
          return;
        }
        this.token = undefined;
        this.set({
          phase: 'error',
          qr: undefined,
          message: 'This QR code has expired. Refresh QR and scan the new code.',
        });
        return;
      }
      this.failures = 0;
      this.set({ phase: 'waiting', message: undefined });
    } catch (error) {
      if (!this.active(scope)) return;
      const failure = cameraReconnectFailure(error);
      if (failure.retryable) {
        try {
          const saved = parseCameraQrState(
            await this.port.request({ action: 'qr-state' }, scope.signal),
          );
          if (!this.active(scope)) return;
          if (saved.loggedIn) {
            await this.complete(scope);
            return;
          }
        } catch {
          if (!this.active(scope)) return;
        }
      }
      if (!failure.retryable || ++this.failures > 3) {
        this.token = undefined;
        this.set({ phase: 'error', message: failure.message });
        return;
      }
      this.set({ phase: 'retrying', message: 'Reconnecting to the camera bridge…' });
    }
    this.schedule(scope);
  }
}
