/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { createCipheriv, createHmac, randomBytes } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { createServer, type AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { HausGoveeCore } from '@haus/core';
import { TuyaClient } from '../../src/commissioning/tuya/client.js';
import { computeTuyaHashKey, generateTuyaAesSecret, tuyaAesGcmEncrypt } from '../../src/commissioning/tuya/crypto.js';
import { GoveeUdpLanTransport } from '../../src/integrations/govee-udp.js';
import { HausGoveeService } from '../../src/integrations/govee.service.js';
import {
  TUYA_FRAME_PREFIX_55AA,
  TUYA_FRAME_PREFIX_6699,
  TUYA_FRAME_SUFFIX_AA55,
  TUYA_FRAME_SUFFIX_9966,
  TuyaLanClient,
  crc32,
  decodeTuyaFrame,
} from '../../src/integrations/tuya-lan.js';

function buildMockTuyaReply(
  version: '3.3' | '3.4' | '3.5',
  seqno: number,
  cmd: number,
  json: Record<string, unknown>,
  key: Buffer,
): Buffer {
  const payload = Buffer.from(JSON.stringify(json), 'utf8');
  const ret = Buffer.alloc(4);
  ret.writeUInt32BE(0, 0);

  if (version === '3.5') {
    const iv = randomBytes(12);
    const plain = Buffer.concat([ret, payload]);
    const header = Buffer.alloc(18);
    header.writeUInt32BE(TUYA_FRAME_PREFIX_6699, 0);
    header.writeUInt16BE(0, 4);
    header.writeUInt32BE(seqno, 6);
    header.writeUInt32BE(cmd, 10);
    header.writeUInt32BE(iv.length + plain.length + 16, 14);
    const cipher = createCipheriv('aes-128-gcm', key, iv);
    cipher.setAAD(header.subarray(4, 18));
    const enc = Buffer.concat([cipher.update(plain), cipher.final()]);
    const tag = cipher.getAuthTag();
    const tail = Buffer.alloc(4);
    tail.writeUInt32BE(TUYA_FRAME_SUFFIX_9966, 0);
    return Buffer.concat([header, iv, enc, tag, tail]);
  }

  const cipher = createCipheriv('aes-128-ecb', key, null);
  const enc = Buffer.concat([cipher.update(payload), cipher.final()]);
  const body = Buffer.concat([ret, enc]);
  const trailerLen = version === '3.4' ? 36 : 8;
  const header = Buffer.alloc(16);
  header.writeUInt32BE(TUYA_FRAME_PREFIX_55AA, 0);
  header.writeUInt32BE(seqno, 4);
  header.writeUInt32BE(cmd, 8);
  header.writeUInt32BE(body.length + trailerLen, 12);
  const pre = Buffer.concat([header, body]);
  const suffix = Buffer.alloc(4);
  suffix.writeUInt32BE(TUYA_FRAME_SUFFIX_AA55, 0);
  if (version === '3.4') {
    return Buffer.concat([pre, createHmac('sha256', key).update(pre).digest(), suffix]);
  }
  const c = Buffer.alloc(4);
  c.writeUInt32BE(crc32(pre), 0);
  return Buffer.concat([pre, c, suffix]);
}

describe('Phase 76 live loopback LAN transports & Tuya single-flight auth', () => {
  it('completes live UDP loopback discovery, commands, status query, and public-IP rejection for Govee', async () => {
    const receivedCmds: Array<Record<string, unknown>> = [];
    const deviceSock = createSocket('udp4');
    await new Promise<void>((resolve) => deviceSock.bind(0, '127.0.0.1', () => resolve()));
    const devicePort = deviceSock.address().port;

    const lan = new GoveeUdpLanTransport({
      multicastAddress: '127.0.0.1',
      discoveryPort: devicePort,
      listenPort: 0,
      controlPort: devicePort,
      bindAddress: '127.0.0.1',
      scanWindowMs: 120,
      allowLoopback: true,
    });
    await lan.start();
    const clientPort = lan.getBoundPort();
    expect(clientPort).toBeGreaterThan(0);

    let onBrightness: (() => void) | undefined;
    const brightnessReceived = new Promise<void>((resolve) => {
      onBrightness = resolve;
    });
    deviceSock.on('message', (buf) => {
      const parsed = JSON.parse(buf.toString('utf8')) as { msg: { cmd: string; data: Record<string, unknown> } };
      receivedCmds.push(parsed.msg);
      if (parsed.msg.cmd === 'brightness') onBrightness?.();
      if (parsed.msg.cmd === 'scan') {
        const reply = Buffer.from(
          JSON.stringify({
            msg: { cmd: 'scan', data: { ip: '127.0.0.1', device: 'AA:11:22:33:44:55', sku: 'H619A' } },
          }),
        );
        deviceSock.send(reply, clientPort, '127.0.0.1');
        // Also send malformed junk packet to verify resilience
        deviceSock.send(Buffer.from('{malformed json'), clientPort, '127.0.0.1');
      } else if (parsed.msg.cmd === 'devStatus') {
        const reply = Buffer.from(
          JSON.stringify({ msg: { cmd: 'devStatus', data: { onOff: 1, brightness: 88 } } }),
        );
        deviceSock.send(reply, clientPort, '127.0.0.1');
      }
    });

    try {
      const core = new HausGoveeCore({ allowBle: false, lan });
      const discovered = await core.discoverLan();
      expect(discovered).toHaveLength(1);
      expect(discovered[0]!.id).toBe('govee:AA1122334455');

      const res = await core.executeCommand(discovered[0]!.id, { type: 'brightness', value: 75 });
      expect(res.ok).toBe(true);
      expect(res.transportUsed).toBe('lan');
      await brightnessReceived;
      expect(receivedCmds.some((m) => m.cmd === 'brightness')).toBe(true);

      const status = await lan.queryStatus('127.0.0.1');
      expect(status?.brightness).toBe(88);

      await expect(lan.sendCommand('8.8.8.8', { msg: { cmd: 'turn' } })).rejects.toThrow(
        'govee_lan_blocked_non_local_ip',
      );
    } finally {
      await lan.stop();
      await new Promise<void>((resolve) => deviceSock.close(() => resolve()));
    }
  });

  it('completes live TCP loopback Tuya LAN v3.3, v3.4, and v3.5 round-trips and rejects tampered frames/public IPs', async () => {
    const localKey = '0123456789abcdef';
    const keyBuf = Buffer.from(localKey, 'utf8');

    for (const version of ['3.3', '3.4', '3.5'] as const) {
      let currentDps: Record<string, unknown> = { '1': false };
      const server = createServer((socket) => {
        socket.on('data', (rawChunk) => {
          const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
          const seq = version === '3.5' ? chunk.readUInt32BE(6) : chunk.readUInt32BE(4);
          const cmd = version === '3.5' ? chunk.readUInt32BE(10) : chunk.readUInt32BE(8);
          if (cmd === 0x07 || cmd === 0x0d) {
            currentDps = { '1': true };
            socket.write(buildMockTuyaReply(version, seq, cmd, { dps: currentDps }, keyBuf));
          } else {
            socket.write(buildMockTuyaReply(version, seq, cmd, { dps: currentDps }, keyBuf));
          }
        });
      });

      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
      const port = (server.address() as AddressInfo).port;
      const client = new TuyaLanClient({ port, allowLoopback: true, timeoutMs: 2000 });
      try {
        const ok = await client.sendDps('127.0.0.1', 'dev001', localKey, version, { '1': true });
        expect(ok).toBe(true);
        const dps = await client.queryDps('127.0.0.1', 'dev001', localKey, version);
        expect(dps).toEqual({ '1': true });

        // Negative security test: tamper 1 byte -> CRC32 / HMAC-SHA256 / GCM MUST fail
        const valid = buildMockTuyaReply(version, 9, 0x0a, { dps: { '1': true } }, keyBuf);
        const tampered = Buffer.from(valid);
        tampered[tampered.length - 8]! ^= 0xff;
        expect(() => decodeTuyaFrame(tampered, version, keyBuf)).toThrow();
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    }

    const strictClient = new TuyaLanClient({ allowLoopback: false });
    await expect(strictClient.queryDps('1.1.1.1', 'dev001', localKey, '3.3')).rejects.toThrow(
      'tuya_lan_blocked_non_local_ip',
    );
  });

  it('blocks HA Client ID in production TuyaClient and enforces single-flight token refresh on TuyaApiSession', async () => {
    const prodClient = new TuyaClient({ requireHausClientId: true, env: {} });
    expect(prodClient.getAuthorizationPolicy().status).toBe('AUTHORIZATION_REQUIRED');
    const qr = await prodClient.requestQrCode('user123');
    expect(qr.success).toBe(false);
    expect(qr.code).toBe('AUTHORIZATION_REQUIRED');

    let refreshCount = 0;
    let homeQueries = 0;
    const fetchFn: typeof fetch = async (input, init) => {
      const url = new URL(String(input));
      const headers = (init?.headers ?? {}) as Record<string, string>;
      const rid = headers['X-requestId'] ?? '';
      if (url.pathname.startsWith('/v1.0/m/token/')) {
        refreshCount += 1;
        await new Promise((r) => setTimeout(r, 20));
        const hashKey = computeTuyaHashKey(rid, 'refresh-old');
        const secret = generateTuyaAesSecret(rid, '', hashKey);
        const enc = tuyaAesGcmEncrypt(
          JSON.stringify({
            accessToken: 'access-fresh',
            refreshToken: 'refresh-new',
            uid: 'u1',
            expireTime: 7200,
          }),
          secret,
        );
        return new Response(JSON.stringify({ success: true, t: Date.now(), result: enc }), { status: 200 });
      }
      homeQueries += 1;
      expect(headers['X-token']).toBe('access-fresh');
      const hashKey = computeTuyaHashKey(rid, 'refresh-new');
      const secret = generateTuyaAesSecret(rid, '', hashKey);
      const enc = tuyaAesGcmEncrypt(JSON.stringify([{ ownerId: 'h1', name: 'Main Home' }]), secret);
      return new Response(JSON.stringify({ success: true, t: Date.now(), result: enc }), { status: 200 });
    };

    const client = new TuyaClient({ clientId: 'HAUS_TEST_CID', fetchFn });
    const session = client.createSession({
      user_code: 'u1',
      endpoint: 'https://apigw.iotbing.com',
      terminal_id: 'term-1',
      uid: 'u1',
      token_info: {
        t: Date.now() - 10_000_000,
        uid: 'u1',
        expire_time: 100,
        access_token: 'access-expired',
        refresh_token: 'refresh-old',
      },
    });

    const homes = await Promise.all([
      session.queryHomes(),
      session.queryHomes(),
      session.queryHomes(),
      session.queryHomes(),
      session.queryHomes(),
    ]);
    expect(refreshCount).toBe(1);
    expect(homeQueries).toBe(5);
    expect(homes[0]).toEqual([{ id: 'h1', name: 'Main Home' }]);
  });

  it('wires HausGoveeService into Hub runtime lifecycle and separates TuyaClient dev vs prod auth modes', async () => {
    const devTuya = new TuyaClient({
      authMode: 'development',
      env: { HAUS_TUYA_DEV_CLIENT_ID: 'dev-client' },
    });
    expect(devTuya.getAuthorizationPolicy().status).toBe('DEV_AUTHORIZED');
    expect(devTuya.getAuthorizationPolicy().commercialReleaseBlocker).toBe(true);

    const prodTuya = new TuyaClient({ authMode: 'production', env: {} });
    expect(prodTuya.getAuthorizationPolicy().status).toBe('AUTHORIZATION_REQUIRED');

    const svc = new HausGoveeService({
      allowBle: false,
      apiKey: 'test-key',
      lanOptions: { listenPort: 0, bindAddress: '127.0.0.1', allowLoopback: true, scanWindowMs: 40 },
    });
    const dev = svc.getCore().upsertDevice({
      rawId: '0AA36074F4EEEF30',
      sku: 'H6022',
      name: 'Table Lamp 2',
      transport: 'cloud',
    });
    expect(svc.listDevices()).toHaveLength(1);
    expect(svc.listHausDevices()[0]?.id).toBe(dev.id);
    await svc.onModuleDestroy();
  });
});
