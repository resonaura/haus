/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AirPlayRtspControlServer, AirPlayRtspSenderClient } from '../../src/protocols/airplay.js';
import {
  CastV2DevReceiverServer,
  createOpenScreenDeveloperReceiverIdentity,
} from '../../src/protocols/cast.js';
import { DlnaMediaRendererServer } from '../../src/protocols/dlna.js';

const INTEROP_PYTHON = process.env.HAUS_INTEROP_PYTHON ?? '/tmp/haus-interop-venv/bin/python';
const HAS_INTEROP_PYTHON = existsSync(INTEROP_PYTHON);
const HAS_SHAIRPORT_SYNC =
  spawnSync('which', ['shairport-sync'], { encoding: 'utf8' }).status === 0;

function buildStereoWav(freqHz: number, durationSec: number, sampleRate = 44100): Buffer {
  const frames = Math.round(sampleRate * durationSec);
  const pcm = Buffer.alloc(frames * 4);
  for (let i = 0; i < frames; i++) {
    const v = Math.round(Math.sin((2 * Math.PI * freqHz * i) / sampleRate) * 16000);
    pcm.writeInt16LE(v, i * 4);
    pcm.writeInt16LE(v, i * 4 + 2);
  }
  const hdr = Buffer.alloc(44);
  hdr.write('RIFF', 0);
  hdr.writeUInt32LE(36 + pcm.length, 4);
  hdr.write('WAVEfmt ', 8);
  hdr.writeUInt32LE(16, 16);
  hdr.writeUInt16LE(1, 20);
  hdr.writeUInt16LE(2, 22);
  hdr.writeUInt32LE(sampleRate, 24);
  hdr.writeUInt32LE(sampleRate * 4, 28);
  hdr.writeUInt16LE(4, 32);
  hdr.writeUInt16LE(16, 34);
  hdr.write('data', 36);
  hdr.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([hdr, pcm]);
}

function goertzel(samples: Float32Array, stride: number, hz: number, sr: number): number {
  const n = Math.floor(samples.length / stride);
  if (n === 0) return 0;
  const k = Math.round((n * hz) / sr);
  const coeff = 2 * Math.cos((2 * Math.PI * k) / n);
  let s1 = 0;
  let s2 = 0;
  for (let i = 0; i < n; i++) {
    const s0 = samples[i * stride]! + coeff * s1 - s2;
    s2 = s1;
    s1 = s0;
  }
  return Math.sqrt(Math.max(0, s1 * s1 + s2 * s2 - coeff * s1 * s2)) / (n / 2);
}

async function runPythonJson(code: string): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const child = spawn(INTEROP_PYTHON, ['-c', code], { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d: Buffer) => {
      stdout += d.toString('utf8');
    });
    child.stderr.on('data', (d: Buffer) => {
      stderr += d.toString('utf8');
    });
    child.once('error', reject);
    child.once('close', (codeExit) => {
      if (codeExit !== 0) {
        reject(new Error(`python_exit_${codeExit}:${stderr.slice(-500)}`));
        return;
      }
      try {
        resolve(JSON.parse(stdout.trim()) as Record<string, unknown>);
      } catch {
        reject(new Error(`invalid_python_json:${stdout.slice(-300)}:${stderr.slice(-300)}`));
      }
    });
  });
}

describe('Independent Third-Party Protocol Interoperability (Sections 11 & 12)', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0)
      await cleanups
        .pop()?.()
        .catch(() => undefined);
  });

  it.skipIf(!HAS_INTEROP_PYTHON)(
    'interoperates with independent pyatv (RAOP AirPlay Sender), async-upnp-client (DLNA Controller), and pychromecast (CastV2 Protobuf Client) exchanging real 440 Hz audio',
    async () => {
      const tmp = mkdtempSync(join(tmpdir(), 'haus-3p-interop-'));
      cleanups.push(async () => rmSync(tmp, { recursive: true, force: true }));
      const wavBuf = buildStereoWav(440, 0.5, 44100);
      const wavPath = join(tmp, 'tone440.wav');
      writeFileSync(wavPath, wavBuf);

      const httpSrv = createHttpServer((_req, res) => {
        res.writeHead(200, {
          'Content-Type': 'audio/wav',
          'Content-Length': String(wavBuf.length),
        });
        res.end(wavBuf);
      });
      await new Promise<void>((r) => httpSrv.listen(0, '127.0.0.1', r));
      cleanups.push(() => new Promise<void>((r) => httpSrv.close(() => r())));
      const addr = httpSrv.address();
      if (!addr || typeof addr === 'string') throw new Error('http_bind_failed');
      const wavUrl = `http://127.0.0.1:${addr.port}/tone440.wav`;

      let dlnaFrames = 0;
      let dlnaVol = -1;
      const dlna = new DlnaMediaRendererServer({
        udn: 'haus-3p-dmr',
        friendlyName: 'Haus ThirdParty DMR',
        onDecodedAudioFrame: (_s, f) => {
          dlnaFrames += f;
        },
        onVolumeChange: (v) => {
          dlnaVol = v;
        },
      });
      const dlnaBound = await dlna.start();
      cleanups.push(() => dlna.stop());

      let castFrames = 0;
      let castVol = -1;
      const cast = new CastV2DevReceiverServer({
        friendlyName: 'Haus ThirdParty Cast',
        identity: createOpenScreenDeveloperReceiverIdentity('cast-3p-1'),
        onDecodedAudioFrame: (_s, f) => {
          castFrames += f;
        },
        onVolume: (v) => {
          castVol = v;
        },
      });
      const castBound = await cast.start(0, '127.0.0.1');
      cleanups.push(() => cast.stop());

      const apChunks: Float32Array[] = [];
      let apFrames = 0;
      let apVol = -1;
      const ap = new AirPlayRtspControlServer({
        friendlyName: 'Haus ThirdParty AirPlay',
        deviceMacId: '02:48:41:55:53:88',
        category: 'speaker',
        onAudioFrame: (f) => {
          apFrames += Math.floor(f.pcmFloat32Interleaved.length / 2);
          apChunks.push(f.pcmFloat32Interleaved);
        },
        onVolumePct: (v) => {
          apVol = v;
        },
      });
      const apBound = await ap.start();
      cleanups.push(() => ap.stop());

      const pyCode = `
import asyncio, json, ssl, socket, struct
import aiohttp
from async_upnp_client.aiohttp import AiohttpSessionRequester
from async_upnp_client.client_factory import UpnpFactory
from async_upnp_client.profiles.dlna import DmrDevice
import pyatv
from pyatv.conf import AppleTV, ManualService
from pyatv.const import Protocol
from pychromecast.generated.cast_channel_pb2 import CastMessage

async def run_all():
    out = {}
    async with aiohttp.ClientSession() as session:
        req = AiohttpSessionRequester(session)
        device = await UpnpFactory(req).async_create_device(${JSON.stringify(dlnaBound.descriptionUrl)})
        dmr = DmrDevice(device, None)
        await dmr.async_set_transport_uri(${JSON.stringify(wavUrl)}, "Haus 440Hz")
        await dmr.async_play()
        await dmr.async_set_volume_level(0.72)
        await asyncio.sleep(0.35)
        await dmr.async_update()
        st = str(dmr.transport_state)
        await dmr.async_stop()
        out["dlna"] = {"ok": True, "friendlyName": device.friendly_name, "state": st}

    conf = AppleTV("127.0.0.1", "Haus ThirdParty AirPlay")
    conf.add_service(ManualService("024841555388", Protocol.RAOP, ${apBound.port}, properties={"cn": "0", "et": "0", "ch": "2", "sr": "44100", "ss": "16", "tp": "UDP", "am": "AudioAccessory5,1"}))
    atv = await pyatv.connect(conf, asyncio.get_running_loop())
    try:
        await atv.stream.stream_file(${JSON.stringify(wavPath)})
        out["pyatv"] = {"ok": True}
    finally:
        atv.close()

    ctx = ssl.create_default_context()
    ctx.check_hostname = False
    ctx.verify_mode = ssl.CERT_NONE
    raw = socket.create_connection(("127.0.0.1", ${castBound.port}), timeout=5)
    sock = ctx.wrap_socket(raw, server_hostname="127.0.0.1")
    def send(ns, dst, payload):
        m = CastMessage()
        m.protocol_version = CastMessage.CASTV2_1_0
        m.source_id = "pychromecast-sender"
        m.destination_id = dst
        m.namespace = ns
        m.payload_type = CastMessage.STRING
        m.payload_utf8 = json.dumps(payload)
        data = m.SerializeToString()
        sock.sendall(struct.pack(">I", len(data)) + data)
    def recv():
        hdr = b""
        while len(hdr) < 4: hdr += sock.recv(4 - len(hdr))
        ln = struct.unpack(">I", hdr)[0]
        body = b""
        while len(body) < ln: body += sock.recv(ln - len(body))
        m = CastMessage()
        m.ParseFromString(body)
        return m
    send("urn:x-cast:com.google.cast.tp.connection", "receiver-0", {"type": "CONNECT"})
    send("urn:x-cast:com.google.cast.receiver", "receiver-0", {"type": "LAUNCH", "requestId": 1, "appId": "CC1AD845"})
    r1 = json.loads(recv().payload_utf8)
    sid = r1["status"]["applications"][0]["sessionId"]
    send("urn:x-cast:com.google.cast.tp.connection", sid, {"type": "CONNECT"})
    send("urn:x-cast:com.google.cast.media", sid, {"type": "LOAD", "requestId": 2, "autoplay": True, "media": {"contentId": ${JSON.stringify(wavUrl)}, "contentType": "audio/wav", "streamType": "BUFFERED"}})
    r2 = json.loads(recv().payload_utf8)
    send("urn:x-cast:com.google.cast.receiver", "receiver-0", {"type": "SET_VOLUME", "requestId": 3, "volume": {"level": 0.65}})
    r3 = json.loads(recv().payload_utf8)
    sock.close()
    out["cast"] = {"ok": r2.get("type") == "MEDIA_STATUS", "playerState": r2["status"][0]["playerState"], "vol": r3["status"]["volume"]["level"]}
    print(json.dumps(out))

asyncio.run(run_all())
`;

      const res = await runPythonJson(pyCode);
      expect((res.dlna as { ok: boolean }).ok).toBe(true);
      expect(dlnaFrames).toBeGreaterThanOrEqual(20_000);
      expect(dlnaVol).toBe(72);

      expect((res.pyatv as { ok: boolean }).ok).toBe(true);
      expect(apFrames).toBeGreaterThanOrEqual(20_000);
      expect(apVol).toBeGreaterThanOrEqual(0);
      expect(goertzel(apChunks[5]!, 2, 440, 44100)).toBeGreaterThan(0.2);

      expect((res.cast as { ok: boolean; playerState: string }).ok).toBe(true);
      expect(castFrames).toBeGreaterThanOrEqual(20_000);
      expect(castVol).toBeCloseTo(0.65, 2);
    },
    25_000,
  );

  it.skipIf(!HAS_SHAIRPORT_SYNC)(
    'streams real 440 Hz stereo audio from Haus AirPlayRtspSenderClient into independent shairport-sync receiver (-o stdout on lo0) and verifies decoded PCM',
    async () => {
      const probeSock = createNetServer();
      await new Promise<void>((r) => probeSock.listen(0, '127.0.0.1', r));
      const pAddr = probeSock.address();
      if (!pAddr || typeof pAddr === 'string') throw new Error('port_alloc_failed');
      const port = pAddr.port;
      await new Promise<void>((r) => probeSock.close(() => r()));

      const tmp = mkdtempSync(join(tmpdir(), 'haus-shairport-'));
      const confPath = join(tmp, 'shairport.conf');
      writeFileSync(
        confPath,
        `general = {\n  name = "HausLoopbackPeer";\n  port = ${port};\n  interface = "lo0";\n  output_backend = "stdout";\n  ignore_volume_control = "yes";\n};\nmetadata = {\n  enabled = "no";\n};\n`,
      );
      cleanups.push(async () => rmSync(tmp, { recursive: true, force: true }));

      const sh = spawn('shairport-sync', ['--service-type', 'classic', '-c', confPath], {
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      cleanups.push(async () => {
        if (sh.exitCode === null) sh.kill('SIGTERM');
      });

      const outChunks: Buffer[] = [];
      sh.stdout.on('data', (d: Buffer) => outChunks.push(d));
      await new Promise((r) => setTimeout(r, 700));

      const client = new AirPlayRtspSenderClient('127.0.0.1', port);
      cleanups.push(() => client.close());
      const conn = await client.connectAndStartRecord();
      expect(conn.serverAudioPort).toBeGreaterThan(0);

      const sr = 44100;
      const pktFrames = 352;
      for (let p = 0; p < 420; p++) {
        const block = new Float32Array(pktFrames * 2);
        for (let i = 0; i < pktFrames; i++) {
          const idx = p * pktFrames + i;
          const v = Math.sin((2 * Math.PI * 440 * idx) / sr) * 0.6;
          block[i * 2] = v;
          block[i * 2 + 1] = v;
        }
        client.sendAudioFrame(block);
        if (p % 10 === 0) await new Promise((r) => setTimeout(r, 75));
      }
      await new Promise((r) => setTimeout(r, 500));
      await client.close();
      sh.kill('SIGTERM');

      const raw = Buffer.concat(outChunks);
      expect(raw.byteLength).toBeGreaterThan(200_000);
      const totalFrames = Math.floor(raw.byteLength / 4);
      const mono = new Float32Array(totalFrames);
      for (let i = 0; i < totalFrames; i++) mono[i] = raw.readInt16LE(i * 4) / 32768;
      const tail = mono.subarray(Math.max(0, totalFrames - 8192), Math.max(0, totalFrames - 4096));
      expect(goertzel(tail, 1, 440, sr)).toBeGreaterThan(0.4);
    },
    25_000,
  );
});
