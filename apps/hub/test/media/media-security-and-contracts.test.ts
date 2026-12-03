/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { createServer } from 'node:net';
import { spawn } from 'node:child_process';
import { MEDIA_API_PATHS } from '@haus/core/media';
import { AirPlayRtspControlServer, type MigrationHostExecutor } from '@haus/media';
import { AuthGuard } from '../../src/auth/auth.guard.js';
import { HubAuthService } from '../../src/auth/service.js';
import { HUB_AUTH_SERVICE } from '../../src/auth/tokens.js';
import {
  runMigrateAudioCli,
  verifyReplacementHausReceiver,
} from '../../src/cli/migrate-audio.js';
import { MediaController } from '../../src/media/media.controller.js';
import { HUB_MEDIA_SERVICE, HubMediaService } from '../../src/media/media.service.js';

describe('@haus/hub — Media HTTP Security, Contract Alignment & Migration Fail-Closed Checks', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.().catch(() => undefined);
    }
  });

  async function createAuthenticatedMediaApp() {
    const authService = new HubAuthService({
      hubId: 'hub-sec-01',
      homeId: 'home-alpha',
      hubName: 'Security Test Hub',
      apiToken: 'admin-secret-token',
    });
    authService.registerToken('member-secret-token', {
      clientId: 'client-member-1',
      clientRole: 'member',
      clientName: 'Family Member',
    });
    authService.registerToken('guest-secret-token', {
      clientId: 'client-guest-1',
      clientRole: 'guest',
      clientName: 'Weekend Guest',
    });

    const mediaService = new HubMediaService(authService);
    const mod = await Test.createTestingModule({
      controllers: [MediaController],
      providers: [
        { provide: HUB_AUTH_SERVICE, useValue: authService },
        { provide: HUB_MEDIA_SERVICE, useValue: mediaService },
        AuthGuard,
      ],
    }).compile();

    const app = mod.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    await app.init();
    await app.getHttpAdapter().getInstance().ready();

    mediaService.upsertHomeMediaEntity({
      entityId: 'media_player.narnia_dac',
      deviceId: 'dev-narnia',
      name: 'Narnia Test DAC',
      roomId: 'narnia',
      roomName: 'Narnia',
      available: true,
    });
    const device = mediaService.listReconciledDevices()[0]!;

    cleanups.push(async () => {
      await app.close();
      await mediaService.onModuleDestroy();
    });

    await app.listen(0, '127.0.0.1');
    const addr = app.getHttpServer().address();
    if (!addr || typeof addr === 'string') throw new Error('missing_listen_address');
    const baseUrl = `http://127.0.0.1:${addr.port}`;
    return { app, authService, mediaService, device, baseUrl };
  }

  it('rejects unauthenticated requests, ignores spoofed @Body().actor roles/homes, blocks guest escalation, and terminates streams on client revocation', async () => {
    const { authService, mediaService, device, baseUrl } = await createAuthenticatedMediaApp();

    // 1. Unauthenticated request blocked with 401
    const unauth = await fetch(`${baseUrl}${MEDIA_API_PATHS.overview}`);
    expect(unauth.status).toBe(401);

    // 2. Guest cannot configure receiver EVEN IF forging body.actor.role = "admin"!
    const spoofedReceiver = await fetch(`${baseUrl}${MEDIA_API_PATHS.receiver}`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer guest-secret-token',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        actor: {
          userId: 'forged-admin',
          homeId: 'home-other',
          role: 'admin',
          explicitMicrophoneConsent: true,
        },
        hubId: 'hub-sec-01',
        enabled: false,
      }),
    });
    expect(spoofedReceiver.status).toBe(403);

    // 3. Member cannot configure admin receiver settings either
    const memberReceiver = await fetch(`${baseUrl}${MEDIA_API_PATHS.receiver}`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer member-secret-token',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        hubId: 'hub-sec-01',
        enabled: true,
        friendlyName: 'Changed By Member',
        hausIcon: 'speaker',
        airplayCategory: 'speaker',
        physicalOutputDeviceId: 'default',
        defaultVolumePct: 40,
        maxVolumePct: 90,
        accessPolicy: 'home-members',
        enabledProtocols: ['haus-native'],
        arbitrationPolicy: 'prioritize-intercom',
        intercomInterruptionBehavior: 'duck',
        duckingAttenuationDb: 14,
        appleHomeEnabled: false,
      }),
    });
    expect(memberReceiver.status).toBe(403);

    // 4. Guest forging body.actor.role='admin' & explicitMicrophoneConsent=true STILL cannot start system audio or intercom
    const guestRoute = await fetch(`${baseUrl}${MEDIA_API_PATHS.routes}`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer guest-secret-token',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        actor: { userId: 'evil-admin', role: 'admin', explicitMicrophoneConsent: true },
        sourceKind: 'client-system-audio',
        destinationDeviceIds: [device.id],
      }),
    });
    expect(guestRoute.status).toBe(403);

    const guestIntercom = await fetch(`${baseUrl}${MEDIA_API_PATHS.intercomCalls}`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer guest-secret-token',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        actor: { userId: 'evil-admin', role: 'admin', explicitMicrophoneConsent: true },
        destinationIds: ['hub:hub-sec-01'],
        mode: 'two-way-full-duplex',
        explicitMicrophoneConsent: true,
      }),
    });
    expect(guestIntercom.status).toBe(403);

    // 5. Unconsented member push-to-talk call rejected
    const unconsentedPtt = await fetch(`${baseUrl}${MEDIA_API_PATHS.intercomCalls}`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer member-secret-token',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        destinationIds: ['hub:hub-sec-01'],
        mode: 'push-to-talk',
        explicitMicrophoneConsent: false,
      }),
    });
    expect(unconsentedPtt.status).toBe(403);

    // 6. Valid member starts route & consented intercom call, then revoking client terminates both immediately
    const okRoute = await fetch(`${baseUrl}${MEDIA_API_PATHS.routes}`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer member-secret-token',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        sourceKind: 'home-device',
        sourceLabel: 'Narnia Tone',
        destinationDeviceIds: [device.id],
      }),
    });
    expect(okRoute.status).toBe(201);
    const createdRoute = (await okRoute.json()) as { routeId: string; ownerUserId: string };
    expect(createdRoute.ownerUserId).toBe('client-member-1');

    const okCall = await fetch(`${baseUrl}${MEDIA_API_PATHS.intercomCalls}`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer member-secret-token',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        destinationIds: ['hub:hub-sec-01'],
        mode: 'push-to-talk',
        explicitMicrophoneConsent: true,
      }),
    });
    expect(okCall.status).toBe(201);

    // Guest cannot stop member's route
    const guestStop = await fetch(`${baseUrl}${MEDIA_API_PATHS.routeStop(createdRoute.routeId)}`, {
      method: 'POST',
      headers: { authorization: 'Bearer guest-secret-token', 'content-type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(guestStop.status).toBe(403);

    // Revoking member client terminates active route and Intercom call cleanly
    const revokedCount = await authService.revokeClient('client-member-1');
    expect(revokedCount).toBe(1);
    await new Promise((r) => setTimeout(r, 25));

    const overviewAfterRevoke = await mediaService.getFullMediaOverview();
    expect(overviewAfterRevoke.activeRoutes).toHaveLength(0);
    expect(overviewAfterRevoke.activeIntercomCalls).toHaveLength(0);

    // Oversized destination array rejected
    const hugeRoute = await fetch(`${baseUrl}${MEDIA_API_PATHS.routes}`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer admin-secret-token',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        sourceKind: 'home-device',
        destinationDeviceIds: Array.from({ length: 100 }, () => device.id),
      }),
    });
    expect(hugeRoute.status).toBe(400);
  });

  it('fails closed and rolls back legacy shairport migration when replacement haus-hub is not active', async () => {
    const executedCommands: string[] = [];
    const fakeHost: MigrationHostExecutor = {
      targetLabel: 'test@isolated-vm',
      async exec(command: string) {
        executedCommands.push(command);
        if (command.startsWith('hostname')) return { exitCode: 0, stdout: 'narnia-vm\n', stderr: '' };
        if (command.startsWith('cat /etc/machine-id')) {
          return { exitCode: 0, stdout: 'machine-123\n', stderr: '' };
        }
        if (command.includes('systemctl is-active') && command.includes('shairport-sync')) {
          return { exitCode: 0, stdout: 'active\n', stderr: '' };
        }
        if (command.includes('systemctl is-enabled') && command.includes('shairport-sync')) {
          return { exitCode: 0, stdout: 'enabled\n', stderr: '' };
        }
        // Replacement verification MUST fail when haus-hub is NOT active!
        if (command.includes('haus-hub')) {
          return { exitCode: 3, stdout: '', stderr: '' };
        }
        return { exitCode: 0, stdout: '', stderr: '' };
      },
    };

    const exitCode = await runMigrateAudioCli(
      ['--action', 'cutover', '--host', 'isolated-vm', '--user', 'test'],
      { executor: fakeHost },
    );

    expect(exitCode).toBe(1);
    expect(executedCommands.some((c) => c.includes('systemctl start') && c.includes('shairport-sync'))).toBe(
      true,
    );
    expect(executedCommands.some((c) => c.includes('|| echo active'))).toBe(false);
  });

  it('rejects a dummy 200-OK RTSP server that discards audio and accepts a real decoding AirPlay receiver during migration verification', async () => {
    const localProbeExecutor: MigrationHostExecutor = {
      targetLabel: 'local-probe@127.0.0.1',
      async exec(command: string) {
        if (command.includes('haus-hub')) return { exitCode: 0, stdout: 'active\n', stderr: '' };
        if (command.includes('/api/status')) return { exitCode: 0, stdout: 'healthy\n', stderr: '' };
        return new Promise((resolve) => {
          const child = spawn('sh', ['-c', command], { stdio: ['ignore', 'pipe', 'pipe'] });
          const out: Buffer[] = [];
          const err: Buffer[] = [];
          child.stdout.on('data', (c: Buffer) => out.push(c));
          child.stderr.on('data', (c: Buffer) => err.push(c));
          child.on('close', (code) =>
            resolve({
              exitCode: code ?? 1,
              stdout: Buffer.concat(out).toString('utf8'),
              stderr: Buffer.concat(err).toString('utf8'),
            }),
          );
        });
      },
    };

    // 1. Dummy RTSP server returning 200 OK to every command while discarding audio MUST FAIL
    const dummySrv = createServer((socket) => {
      let buf = '';
      socket.on('data', (chunk) => {
        buf += chunk.toString('latin1');
        while (buf.includes('\r\n\r\n')) {
          const idx = buf.indexOf('\r\n\r\n');
          const head = buf.slice(0, idx);
          const clm = /content-length:\s*(\d+)/i.exec(head);
          const len = clm ? Number.parseInt(clm[1]!, 10) : 0;
          if (buf.length < idx + 4 + len) break;
          buf = buf.slice(idx + 4 + len);
          const first = head.split('\r\n')[0] ?? '';
          const cseq = /cseq:\s*(\d+)/i.exec(head)?.[1] ?? '1';
          if (first.startsWith('GET /info')) {
            const body = JSON.stringify({ pairVerifySupported: true });
            socket.write(`RTSP/1.0 200 OK\r\nCSeq: ${cseq}\r\nContent-Length: ${body.length}\r\n\r\n${body}`);
          } else if (first.startsWith('SETUP')) {
            socket.write(`RTSP/1.0 200 OK\r\nCSeq: ${cseq}\r\nTransport: RTP/AVP/UDP;unicast;mode=record;server_port=59999\r\nSession: 1\r\n\r\n`);
          } else {
            socket.write(`RTSP/1.0 200 OK\r\nCSeq: ${cseq}\r\n\r\n`);
          }
        }
      });
    });
    await new Promise<void>((r) => dummySrv.listen(0, '127.0.0.1', () => r()));
    cleanups.push(async () => {
      await new Promise<void>((r) => dummySrv.close(() => r()));
    });
    const dummyPort = (dummySrv.address() as { port: number }).port;

    const dummyAccepted = await verifyReplacementHausReceiver(localProbeExecutor, {
      airplayPort: dummyPort,
    });
    expect(dummyAccepted).toBe(false);

    // 2. Real Haus AirPlayRtspControlServer that actually receives & decodes 440 Hz RTP MUST PASS
    let decodedFramesObserved = 0;
    const realRx = new AirPlayRtspControlServer({
      host: '127.0.0.1',
      port: 0,
      friendlyName: 'Migration Verified Receiver',
      deviceMacId: 'AA:BB:CC:DD:EE:99',
      category: 'speaker',
      onAudioFrame: (frame) => {
        decodedFramesObserved += Math.floor(frame.pcmFloat32Interleaved.length / 2);
      },
    });
    const startedRx = await realRx.start();
    cleanups.push(() => realRx.stop());

    const realAccepted = await verifyReplacementHausReceiver(localProbeExecutor, {
      airplayPort: startedRx.port,
    });
    expect(realAccepted).toBe(true);
    expect(decodedFramesObserved).toBeGreaterThanOrEqual(1000);
  });
});
