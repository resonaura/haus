/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { Agent, request, type RequestOptions } from 'node:https';
import type { Duplex } from 'node:stream';
import type { ConnectionSecurity } from '@haus/core/protocol';
import { connectSecureChannel } from './tls.js';

export type HttpFetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export interface SecureHttpTrust {
  readonly origin: string;
  readonly ca?: string | Buffer;
  readonly expectedFingerprint256?: string;
}

/** Application bytes are handed to HTTPS only after the fresh hybrid handshake is verified. */
class VerifiedAgent extends Agent {
  security?: ConnectionSecurity;
  constructor(private readonly trust: SecureHttpTrust) {
    super({ keepAlive: true, maxSockets: 8, maxFreeSockets: 2, maxCachedSessions: 0 });
  }

  override createConnection(
    _options: RequestOptions,
    callback?: (error: Error | null, stream: Duplex) => void,
  ): undefined {
    this.security = undefined;
    if (!callback) throw new Error('asynchronous_verified_tls_required');
    const url = new URL(this.trust.origin);
    void connectSecureChannel({
      host: url.hostname.replace(/^\[|\]$/g, ''),
      port: Number(url.port || 443),
      ca: this.trust.ca,
      expectedFingerprint256: this.trust.expectedFingerprint256,
    }).then(
      ({ socket, security }) => {
        this.security = security;
        callback(null, socket);
      },
      (error: unknown) => {
        // Node's documented error callback takes no stream (the declaration requires it).
        Reflect.apply(callback, undefined, [
          error instanceof Error ? error : new Error('secure_http_connection_failed'),
        ]);
      },
    );
    return undefined;
  }
}

/** Origin-bound fetch adapter for Node/Electron/Bun control and subscription traffic. */
export class SecureHttpClient {
  private readonly agent: VerifiedAgent;
  constructor(private readonly trust: SecureHttpTrust) {
    const url = new URL(trust.origin);
    if (url.protocol !== 'https:' || url.origin !== trust.origin || url.username || url.password)
      throw new Error('invalid_secure_http_origin');
    this.agent = new VerifiedAgent(trust);
    this.fetch = agentFetch(trust.origin, this.agent);
  }

  get security(): ConnectionSecurity | undefined {
    return this.agent.security;
  }

  readonly fetch: HttpFetch;
  close(): void {
    this.agent.destroy();
  }
}

export function agentFetch(origin: string, agent: Agent): HttpFetch {
  return async (input, init) => {
    const source = new Request(input, init);
    const url = new URL(source.url);
    if (url.origin !== origin || url.username || url.password)
      throw new Error('secure_http_origin_changed');
    source.signal.throwIfAborted();
    return new Promise<Response>((resolve, reject) => {
      const headers: Record<string, string> = {};
      source.headers.forEach((value, name) => {
        headers[name] = value;
      });
      if (typeof init?.body === 'string')
        headers['content-length'] = String(Buffer.byteLength(init.body));
      headers['accept-encoding'] ??= 'identity';
      const outgoing = request(
        url,
        { method: source.method, headers, agent, signal: source.signal },
        (incoming) => {
          const responseHeaders = new Headers();
          for (const [name, value] of Object.entries(incoming.headers)) {
            if (Array.isArray(value)) for (const part of value) responseHeaders.append(name, part);
            else if (value !== undefined) responseHeaders.set(name, value);
          }
          const status = incoming.statusCode ?? 500;
          const empty =
            source.method === 'HEAD' || status === 204 || status === 205 || status === 304;
          if (empty) incoming.resume();
          const iterator = incoming[Symbol.asyncIterator]();
          const body = new ReadableStream<Uint8Array>({
            async pull(controller) {
              try {
                const next = await iterator.next();
                if (next.done) controller.close();
                else if (Buffer.isBuffer(next.value)) controller.enqueue(next.value);
                else controller.error(new Error('invalid_http_response_bytes'));
              } catch (error) {
                controller.error(error);
              }
            },
            cancel() {
              incoming.destroy();
            },
          });
          const response = new Response(empty ? null : body, {
            status,
            statusText: incoming.statusMessage,
            headers: responseHeaders,
          });
          Object.defineProperty(response, 'url', { value: source.url });
          // Redirects are returned without replaying credentials or state-changing requests.
          resolve(response);
        },
      );
      outgoing.on('error', reject);
      if (source.body) {
        const reader = source.body.getReader();
        outgoing.once('close', () => {
          void reader.cancel().catch(() => undefined);
        });
        void (async () => {
          try {
            for (;;) {
              const part = await reader.read();
              if (part.done) break;
              await new Promise<void>((done, failed) =>
                outgoing.write(part.value, (error) => (error ? failed(error) : done())),
              );
            }
            outgoing.end();
          } catch (error) {
            outgoing.destroy(
              error instanceof Error ? error : new Error('http_request_body_failed'),
            );
          }
        })();
      } else outgoing.end();
    });
  };
}
