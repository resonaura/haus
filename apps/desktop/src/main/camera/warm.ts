/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { parseCameraWarmStatus, type CameraWarmStatus } from '@haus/core/transport';
import { CameraWarmLease } from '@haus/ui/controls';
import { parseCameraWarmRequest } from '../../shared/camera.js';

export interface CameraWarmViewer {
  request(request: unknown, signal?: AbortSignal): Promise<unknown>;
  media(url: string, range: string | null, signal?: AbortSignal): Promise<Response>;
  clear(): void;
}
interface CameraOwner {
  readonly hub: string;
  readonly camera: string;
  readonly viewer: CameraWarmViewer;
  readonly lease: CameraWarmLease;
}
interface CameraView {
  readonly owner: CameraOwner;
  readonly lifetime: AbortController;
  reader?: AbortController;
  playing?: Promise<CameraWarmStatus>;
}

/** Main owns lease heartbeats even while the renderer is playing history. No background decoder. */
export class CameraWarmSessions {
  private readonly owners = new Map<string, CameraOwner>();
  private readonly views = new Map<string, CameraView>();
  private closing?: Promise<void>;

  constructor(
    private readonly port: {
      readonly currentHub: () => string | undefined;
      readonly canRetain?: () => boolean;
      readonly createViewer: (hub: string) => CameraWarmViewer;
      readonly onError: (error: unknown) => void;
      readonly onInterrupted: (id: string) => void;
    },
  ) {}

  async request(input: unknown): Promise<CameraWarmStatus | null> {
    const request = parseCameraWarmRequest(input);
    const { id, camera, hub, action } = request;
    if (this.closing) await this.closing;
    let view = this.views.get(id);
    if (view && (view.owner.camera !== camera || view.owner.hub !== hub))
      throw new Error('The camera view changed.');
    if (action === 'open') {
      if (this.port.currentHub() !== hub) throw new Error('The connected home changed.');
      if (!view) {
        const owner = this.owner(hub, camera),
          lifetime = new AbortController();
        owner.lease.hold(lifetime.signal);
        this.views.set(id, { owner, lifetime });
      }
      return null;
    }
    if (!view) {
      if (action === 'close' || action === 'pause') return null;
      throw new Error('Open the camera view before playing it.');
    }
    if (action === 'play') {
      if (this.port.currentHub() !== hub) throw new Error('The connected home changed.');
      if (view.playing && !view.reader?.signal.aborted) return view.playing;
      const reader = new AbortController();
      view.reader = reader;
      const playing = view.owner.lease
        .acquire(reader.signal)
        .then(({ state, signal }) => {
          signal.addEventListener(
            'abort',
            () => {
              if (!reader.signal.aborted) {
                reader.abort(signal.reason);
                this.port.onInterrupted(id);
              }
            },
            { once: true },
          );
          if (signal.aborted && !reader.signal.aborted) this.port.onInterrupted(id);
          return state;
        })
        .catch((error: unknown) => {
          reader.abort(error);
          throw error;
        });
      view.playing = playing;
      return playing;
    }
    view.reader?.abort();
    view.reader = undefined;
    view.playing = undefined;
    if (action === 'close') {
      this.views.delete(id);
      view.lifetime.abort();
    }
    await view.owner.lease.flush();
    return null;
  }

  viewer(camera: string): CameraWarmViewer | undefined {
    const hub = this.port.currentHub();
    const owner = hub ? this.owners.get(`${hub}\n${camera}`) : undefined;
    if (owner?.lease.releasePending) throw new Error('Camera release must be confirmed first.');
    return owner?.viewer;
  }

  media(input: string, range: string | null, signal?: AbortSignal): Promise<Response> {
    const url = new URL(input);
    const match = /^\/([a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})\/(camera\.[a-z0-9_]+)\//.exec(
      url.pathname,
    );
    const view = match && this.views.get(match[1]);
    if (
      url.protocol !== 'haus-media:' ||
      url.hostname !== 'streams' ||
      !view ||
      view.owner.camera !== match?.[2] ||
      view.owner.hub !== this.port.currentHub() ||
      view.owner.lease.releasePending
    )
      throw new Error('The camera view is unavailable.');
    url.pathname = url.pathname.slice(match[1].length + 1);
    return view.owner.viewer.media(url.href, range, signal);
  }

  private owner(hub: string, camera: string): CameraOwner {
    const key = `${hub}\n${camera}`;
    const existing = this.owners.get(key);
    if (existing) return existing;
    const viewer = this.port.createViewer(hub);
    const lease = new CameraWarmLease(
      {
        touch: async (active, signal) =>
          parseCameraWarmStatus(
            await viewer.request(
              {
                method: 'POST',
                path: `/api/cameras/${camera}/warm`,
                data: { active },
              },
              signal,
            ),
          ),
      },
      {
        canRetain: () => this.port.currentHub() === hub && this.port.canRetain?.() === true,
        onError: this.port.onError,
        onIdle: () => {
          if (this.owners.get(key) !== owner) return;
          this.owners.delete(key);
          viewer.clear();
        },
      },
    );
    const owner = { hub, camera, viewer, lease };
    this.owners.set(key, owner);
    return owner;
  }

  close(): Promise<void> {
    if (this.closing) return this.closing;
    const job = Promise.resolve()
      .then(async () => {
        for (const view of this.views.values()) {
          view.reader?.abort();
          view.lifetime.abort();
        }
        this.views.clear();
        const results = await Promise.allSettled(
          [...this.owners.values()].map(async (owner) => {
            await owner.lease.close();
          }),
        );
        const errors = results.flatMap((result) =>
          result.status === 'rejected' ? [result.reason] : [],
        );
        if (errors.length) throw new AggregateError(errors, 'Camera warm release is unconfirmed.');
      })
      .finally(() => {
        if (this.closing === job) this.closing = undefined;
      });
    this.closing = job;
    return job;
  }
}
