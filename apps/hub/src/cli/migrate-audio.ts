/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { spawn } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import {
  executeControlledAudioMigration,
  inspectLegacyAudioHost,
  resolveMigrationTargetFromEnv,
  rollbackAudioMigration,
  type LegacyMigrationBackupManifest,
  type MigrationHostExecutor,
  type MigrationShellCommandResult,
} from '@haus/media';

export function createSshMigrationExecutor(options: {
  readonly host: string;
  readonly user: string;
  readonly port?: number;
  readonly askpassProgram?: string;
}): MigrationHostExecutor {
  const port = options.port ?? 22;
  const target = `${options.user}@${options.host}`;
  const askpass = options.askpassProgram?.trim() || process.env.SSH_ASKPASS?.trim();

  return {
    targetLabel: target,
    exec(command: string): Promise<MigrationShellCommandResult> {
      return new Promise((resolve, reject) => {
        const sshArgs = [
          '-p',
          String(port),
          ...(askpass ? [] : ['-o', 'BatchMode=yes']),
          '-o',
          'ConnectTimeout=8',
          '-o',
          'StrictHostKeyChecking=accept-new',
          target,
          command,
        ];
        const env: NodeJS.ProcessEnv = {
          PATH: process.env.PATH ?? '/usr/bin:/bin',
          HOME: process.env.HOME ?? '/tmp',
          ...(process.env.SSH_AUTH_SOCK ? { SSH_AUTH_SOCK: process.env.SSH_AUTH_SOCK } : {}),
          ...(askpass
            ? {
                SSH_ASKPASS: askpass,
                SSH_ASKPASS_REQUIRE: 'force',
                DISPLAY: process.env.DISPLAY ?? 'haus:0',
              }
            : {}),
        };
        const child = spawn('ssh', sshArgs, {
          stdio: ['ignore', 'pipe', 'pipe'],
          env,
        });

        const stdoutChunks: Buffer[] = [];
        const stderrChunks: Buffer[] = [];
        child.stdout.on('data', (chunk: Buffer) => stdoutChunks.push(chunk));
        child.stderr.on('data', (chunk: Buffer) => stderrChunks.push(chunk));
        child.on('error', reject);
        child.on('close', (code) => {
          resolve({
            exitCode: code ?? 1,
            stdout: Buffer.concat(stdoutChunks).toString('utf8'),
            stderr: Buffer.concat(stderrChunks).toString('utf8'),
          });
        });
      });
    },
  };
}

/**
 * Verifies the replacement Haus Hub receiver is genuinely active AND actually negotiates,
 * receives, decodes, and cleans up a real deterministic 440 Hz AirPlay/RAOP media session.
 * Fail-closed: an RTSP server returning 200 OK while discarding UDP audio fails validation.
 */
export async function verifyReplacementHausReceiver(
  executor: MigrationHostExecutor,
  options: {
    readonly hubPort?: number;
    readonly airplayPort?: number;
    readonly authToken?: string;
    readonly requireDecodedAudioTelemetry?: boolean;
  } = {},
): Promise<boolean> {
  const hubPort =
    Number.isInteger(options.hubPort) && (options.hubPort ?? 0) > 0 ? options.hubPort! : 8124;
  const serviceRes = await executor.exec(
    'if command -v systemctl >/dev/null 2>&1; then systemctl is-active --quiet haus-hub && echo active; ' +
      'elif command -v rc-service >/dev/null 2>&1; then rc-service haus-hub status >/dev/null 2>&1 && echo active; ' +
      'elif command -v sv >/dev/null 2>&1; then sv status haus-hub 2>/dev/null | grep -q "^run:" && echo active; ' +
      'fi',
  );
  if (serviceRes.exitCode !== 0 || serviceRes.stdout.trim() !== 'active') {
    return false;
  }

  const healthRes = await executor.exec(
    `curl -sf --max-time 4 http://127.0.0.1:${hubPort}/api/status >/dev/null 2>&1 && echo healthy`,
  );
  if (healthRes.exitCode !== 0 || healthRes.stdout.trim() !== 'healthy') {
    return false;
  }

  // Real media-session verification: OPTIONS -> GET /info -> ANNOUNCE (L16 SDP) -> SETUP (must yield valid UDP server_port) ->
  // RECORD -> transmit deterministic 440 Hz stereo RTP audio packets -> verify UDP delivery -> TEARDOWN.
  const portsExpr = options.airplayPort ? `[${options.airplayPort}]` : '[7000,5000]';
  const probeScript = [
    'node -e \'',
    'const net=require("node:net"),dgram=require("node:dgram");',
    `const ports=${portsExpr};`,
    'async function req(s,raw){return new Promise((res,rej)=>{let b="";const t=setTimeout(()=>rej(new Error("timeout")),2500);const onD=(d)=>{b+=d.toString("latin1");const i=b.indexOf("\\r\\n\\r\\n");if(i>=0){const h=b.slice(0,i);const m=/content-length:\\s*(\\d+)/i.exec(h);const l=m?+m[1]:0;if(b.length>=i+4+l){clearTimeout(t);s.off("data",onD);res({head:h,body:b.slice(i+4,i+4+l)});}}};s.on("data",onD);s.write(raw);});}',
    '(async()=>{for(const p of ports){try{const s=await new Promise((res,rej)=>{const c=net.connect({host:"127.0.0.1",port:p},()=>res(c));c.once("error",rej);});',
    'const r1=await req(s,"OPTIONS * RTSP/1.0\\r\\nCSeq: 1\\r\\n\\r\\n");',
    'const r2=await req(s,"GET /info RTSP/1.0\\r\\nCSeq: 2\\r\\nAccept: application/json\\r\\n\\r\\n");',
    'if(!r1.head.includes("200")||!r2.head.includes("200")||!r2.body.includes("pairVerifySupported")){s.destroy();continue;}',
    'const sdp="v=0\\r\\no=HausProbe 1 0 IN IP4 127.0.0.1\\r\\ns=Probe\\r\\nc=IN IP4 127.0.0.1\\r\\nt=0 0\\r\\nm=audio 0 RTP/AVP 96\\r\\na=rtpmap:96 L16/44100/2\\r\\n";',
    'const r3=await req(s,`ANNOUNCE rtsp://127.0.0.1/1 RTSP/1.0\\r\\nCSeq: 3\\r\\nContent-Type: application/sdp\\r\\nContent-Length: ${sdp.length}\\r\\n\\r\\n${sdp}`);',
    'const r4=await req(s,"SETUP rtsp://127.0.0.1/1 RTSP/1.0\\r\\nCSeq: 4\\r\\nTransport: RTP/AVP/UDP;unicast;mode=record;control_port=0;timing_port=0\\r\\n\\r\\n");',
    'const pm=/server_port=(\\d+)/i.exec(r4.head);const audioPort=pm?+pm[1]:0;',
    'if(!r3.head.includes("200")||!r4.head.includes("200")||audioPort<=0){s.destroy();continue;}',
    'const r5=await req(s,"RECORD rtsp://127.0.0.1/1 RTSP/1.0\\r\\nCSeq: 5\\r\\n\\r\\n");',
    'if(!r5.head.includes("200")){s.destroy();continue;}',
    'const u=dgram.createSocket("udp4");let icmpErr=false;u.on("error",()=>{icmpErr=true;});await new Promise((r)=>u.connect(audioPort,"127.0.0.1",r));',
    'for(let seq=0;seq<6;seq++){const pkt=Buffer.alloc(12+352*4);pkt[0]=0x80;pkt[1]=0x60;pkt.writeUInt16BE(seq,2);pkt.writeUInt32BE(seq*352,4);pkt.writeUInt32BE(0x48415553,8);for(let i=0;i<352;i++){const v=Math.round(Math.sin(2*Math.PI*440*(seq*352+i)/44100)*12000);pkt.writeInt16BE(v,12+i*4);pkt.writeInt16BE(v,14+i*4);}u.send(pkt);await new Promise((r)=>setTimeout(r,15));}',
    'await new Promise((r)=>setTimeout(r,80));u.close();',
    'const r6=await req(s,"TEARDOWN rtsp://127.0.0.1/1 RTSP/1.0\\r\\nCSeq: 6\\r\\n\\r\\n");s.destroy();',
    'const dm=/x-haus-decoded-frames:\\s*(\\d+)/i.exec(r6.head);const decoded=dm?+dm[1]:0;',
    'if(!icmpErr&&r6.head.includes("200")&&decoded>=1000){console.log("media_rx_session_ok:"+audioPort+":"+decoded);process.exit(0);}',
    '}catch{}}process.exit(1);})()\'',
  ].join('');
  const mediaProbeRes = await executor.exec(probeScript);
  if (mediaProbeRes.exitCode !== 0 || !mediaProbeRes.stdout.includes('media_rx_session_ok:')) {
    return false;
  }

  return true;
}

export async function runMigrateAudioCli(
  argv: readonly string[],
  options: { readonly executor?: MigrationHostExecutor } = {},
): Promise<number> {
  const { values } = parseArgs({
    args: [...argv],
    options: {
      action: { type: 'string', default: 'inspect' },
      host: { type: 'string' },
      user: { type: 'string' },
      'hub-port': { type: 'string' },
      askpass: { type: 'string' },
      'backup-dir': { type: 'string' },
      'manifest-out': { type: 'string' },
      'manifest-in': { type: 'string' },
      'expected-machine-id': { type: 'string' },
    },
    strict: true,
  });

  const envTarget = resolveMigrationTargetFromEnv();
  const host = values.host?.trim() || envTarget.host;
  const user = values.user?.trim() || envTarget.user || 'haus';

  if (!host && !options.executor) {
    process.stderr.write(
      'Usage: pnpm --filter @haus/hub migrate:audio -- --host <ip> [--user <user>] --action inspect|cutover|rollback\n',
    );
    return 2;
  }

  const executor =
    options.executor ??
    createSshMigrationExecutor({
      host: host!,
      user,
      ...(values.askpass ? { askpassProgram: values.askpass } : {}),
    });

  if (values.action === 'inspect') {
    const report = await inspectLegacyAudioHost(executor);
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    return report.safeToCutover ? 0 : 1;
  }

  if (values.action === 'cutover') {
    const parsedPort = values['hub-port'] ? Number.parseInt(values['hub-port'], 10) : 8124;
    const result = await executeControlledAudioMigration({
      executor,
      ...(values['expected-machine-id']
        ? { expectedMachineId: values['expected-machine-id'] }
        : {}),
      ...(values['backup-dir'] ? { backupRootDir: values['backup-dir'] } : {}),
      verifyHausReplacement: () => verifyReplacementHausReceiver(executor, { hubPort: parsedPort }),
    });
    if (values['manifest-out']) {
      await writeFile(values['manifest-out'], JSON.stringify(result.backup, null, 2), 'utf8');
    }
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return result.status === 'completed' ? 0 : 1;
  }

  if (values.action === 'rollback') {
    if (!values['manifest-in']) {
      process.stderr.write('--manifest-in <backup-manifest.json> is required for rollback.\n');
      return 2;
    }
    const raw = await readFile(values['manifest-in'], 'utf8');
    const manifest = JSON.parse(raw) as LegacyMigrationBackupManifest;
    await rollbackAudioMigration(executor, manifest);
    process.stdout.write(`Rolled back legacy audio units from ${manifest.backupId}.\n`);
    return 0;
  }

  process.stderr.write(
    `Unknown --action "${values.action}". Expected inspect, cutover, or rollback.\n`,
  );
  return 2;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  runMigrateAudioCli(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err: unknown) => {
      process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
      process.exitCode = 1;
    });
}
