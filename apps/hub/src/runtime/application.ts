/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import type { INestApplication } from '@nestjs/common';
import type { Server } from 'node:http';
import { Service, ResourceScope } from '@haus/core/lifecycle';
import { defaultMediaRuntime } from '@haus/media/pipeline';
import { createNestApp } from '../nest.js';
import type { NestAppOptions } from '../nest.js';
import { NvrTransport } from '../nvr/transport/service.js';
import { runtimeConfig, type RuntimeConfig } from './config.js';
import { NvrRuntime, type NvrDependencies } from './nvr.js';
import {
  startHubMdnsAdvertisement,
  startHubNvrMdnsAdvertisement,
  type DiscoveryOptions,
} from '../platform/mdns.js';
import { CatalogLifetime } from '../storage/lifetime.js';
import { createHubLogger } from '../platform/logger.js';
import { assessWslEnvironment } from '../platform/wsl.js';
import { openHybridHubListener } from '../http/secure.js';
import { openLocalBrowserHttpsListener } from '../http/local-tls.js';
import { openHubWebListeners } from '../http/web-listener.js';
import { HubConnectionSecurity } from '../http/security.js';

const wslLog = createHubLogger('Hub');

export interface HubServiceOptions {
  env?: NodeJS.ProcessEnv;
  nvr?: NvrDependencies;
  createApp?: (options: NestAppOptions) => Promise<INestApplication>;
  discovery?: (options: DiscoveryOptions) => Promise<(() => Promise<void>) | undefined>;
  diagnostic?: (code: string) => void;
  ready?: (config: RuntimeConfig, port: number) => void;
  secureReady?: (port: number, certificateFingerprint256: string) => void;
}

/** Startup and shutdown share a cached cleanup, including resources acquired before a failed await. */
export function createHubService(options: HubServiceOptions = {}): Service {
  return new Service(async ({ signal, scope }) => {
    const resources = new ResourceScope();
    let closing: Promise<void> | undefined;
    const close = () => (closing ??= resources.close());
    scope.defer(close);
    try {
      signal.throwIfAborted();
      const config = await runtimeConfig(options.env);
      const wsl = assessWslEnvironment({
        env: config.env,
        dataDirectory: config.root,
        mediaDirectory: config.env.HAUS_MEDIA,
        nvrDirectory: config.nvr?.root,
      });
      for (const code of wsl.diagnostics) {
        if (code !== 'wsl_mirrored_networking_active' && code !== 'wsl_nat_mdns_limited') {
          options.diagnostic?.(code);
        }
      }
      for (const warning of wsl.warnings) {
        wslLog.warn(`WSL runtime: ${warning}`);
      }
      signal.throwIfAborted();
      const nvr = config.nvr
        ? await NvrRuntime.open(
            config.nvr,
            signal,
            options.nvr ?? { media: defaultMediaRuntime, diagnostic: options.diagnostic },
          )
        : undefined;
      if (nvr) resources.defer(() => nvr.close());
      signal.throwIfAborted();
      const app = await (options.createApp ?? createNestApp)({
        port: config.port,
        bindAddress: config.address,
        env: config.env,
        nvr: nvr?.options,
        dataDirectory: config.root,
        mediaDirectory: config.env.HAUS_MEDIA || undefined,
      });
      // Close admission before Nest waits for HTTP connections during shutdown.
      resources.defer(async () => {
        const failures: unknown[] = [];
        const server: Server = app.getHttpServer();
        if (server.listening) {
          try {
            server.close();
          } catch (error) {
            failures.push(error);
          }
        }
        const deadline = setTimeout(() => server.closeAllConnections(), 3000);
        deadline.unref();
        if (nvr) {
          try {
            await app.get(NvrTransport).close();
          } catch (error) {
            failures.push(error);
          }
        }
        try {
          await app.get(CatalogLifetime).close();
        } catch (error) {
          failures.push(error);
        }
        try {
          await app.close();
        } catch (error) {
          failures.push(error);
        } finally {
          clearTimeout(deadline);
        }
        if (failures.length) throw new AggregateError(failures, 'hub_transport_shutdown_failed');
      });
      signal.throwIfAborted();
      await app.listen(config.port, config.address);
      signal.throwIfAborted();
      const server: Server = app.getHttpServer();
      const address = server.address();
      if (!address || typeof address === 'string') throw Error('listener_address_unavailable');
      const secure = await openHybridHubListener(server, {
        env: config.env,
        address: config.address,
      });
      if (secure) {
        app.get(HubConnectionSecurity).publish(secure.port);
        resources.defer(() => secure.close());
        options.secureReady?.(secure.port, secure.certificateFingerprint256);
      }
      try {
        const browserHttps = await openLocalBrowserHttpsListener(server, {
          dataDirectory: config.root,
          address: config.address,
          httpPort: address.port,
          env: config.env,
        });
        if (browserHttps) {
          app.get(HubConnectionSecurity).publishBrowserHttps({
            port: browserHttps.port,
            certPem: browserHttps.certPem,
            fingerprint256: browserHttps.fingerprint256,
            selfSigned: browserHttps.selfSigned,
          });
          resources.defer(() => browserHttps.close());
        }
      } catch {
        options.diagnostic?.('hub_local_https_unavailable');
      }
      try {
        const webListeners = await openHubWebListeners(server, {
          address: config.address,
          httpPort: address.port,
          env: config.env,
        });
        if (webListeners) resources.defer(() => webListeners.close());
      } catch {
        options.diagnostic?.('hub_web_listener_unavailable');
      }
      try {
        const advertise =
          options.discovery ?? (nvr ? startHubNvrMdnsAdvertisement : startHubMdnsAdvertisement);
        const stop = await advertise({
          env: config.env,
          signal,
          port: address.port,
          onDiagnostic: options.diagnostic,
        });
        if (stop) resources.defer(stop);
      } catch (error) {
        if (error instanceof AggregateError) throw error;
        signal.throwIfAborted();
        options.diagnostic?.(nvr ? 'nvr_discovery_unavailable' : 'hub_discovery_unavailable');
      }
      signal.throwIfAborted();
      options.ready?.(config, address.port);
      return { close };
    } catch (error) {
      try {
        await close();
      } catch (cleanup) {
        throw new AggregateError([error, cleanup], 'hub_start_failed');
      }
      throw error;
    }
  });
}
