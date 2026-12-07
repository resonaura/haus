/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { Injectable } from '@nestjs/common';
import { HYBRID_TLS_GROUP } from '@haus/core/protocol';

export interface BrowserHttpsInfo {
  readonly port: number;
  readonly certPem: string;
  readonly fingerprint256: string;
  readonly selfSigned: boolean;
}

/** Discovery is a connection hint; only the authenticated TLS handshake establishes trust. */
@Injectable()
export class HubConnectionSecurity {
  private httpsPort?: number;
  private localBrowserHttps?: BrowserHttpsInfo;

  publish(httpsPort: number): void {
    if (!Number.isInteger(httpsPort) || httpsPort < 1 || httpsPort > 65535)
      throw new Error('invalid_secure_port');
    this.httpsPort = httpsPort;
  }

  publishBrowserHttps(info: BrowserHttpsInfo): void {
    if (!Number.isInteger(info.port) || info.port < 1 || info.port > 65535)
      throw new Error('invalid_browser_https_port');
    this.localBrowserHttps = info;
  }

  browserHttps(): BrowserHttpsInfo | undefined {
    return this.localBrowserHttps;
  }

  offer() {
    return this.httpsPort === undefined
      ? undefined
      : {
          version: 1,
          httpsPort: this.httpsPort,
          negotiatedGroupRequired: HYBRID_TLS_GROUP,
          authentication: 'classical-certificate',
        };
  }
}
