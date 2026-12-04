/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import https from 'node:https';
import { tmpdir } from 'node:os';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { app, BrowserWindow, session } from 'electron';
import QRCode from 'qrcode';
import { renderCalibrationBrowserHtml } from '../../hub/dist/media/calibration/browser.js';
import { CalibrationSessionCoordinator } from '../../hub/dist/media/calibration/session.js';

function pickNonLocalhostBindIp() {
  for (const entries of Object.values(networkInterfaces())) {
    if (!entries) continue;
    for (const e of entries) {
      if (e.family === 'IPv4' && !e.internal && !e.address.startsWith('169.254.')) {
        return e.address;
      }
    }
  }
  return '127.0.0.2';
}

// Enable deterministic Chromium fake audio input device + auto-grant mic permission in isolated E2E
app.commandLine.appendSwitch('use-fake-ui-for-media-stream');
app.commandLine.appendSwitch('use-fake-device-for-media-stream');
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

function createDisposableHttpsCertForIp(ip) {
  const dir = mkdtempSync(join(tmpdir(), 'haus-cal-tls-'));
  const keyPath = join(dir, 'key.pem');
  const certPath = join(dir, 'cert.pem');
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-keyout',
      keyPath,
      '-out',
      certPath,
      '-days',
      '1',
      '-subj',
      `/CN=${ip}`,
      '-addext',
      `subjectAltName=IP:${ip}`,
    ],
    { stdio: 'pipe' },
  );
  const key = readFileSync(keyPath, 'utf8');
  const cert = readFileSync(certPath, 'utf8');
  const derMatch = /-----BEGIN CERTIFICATE-----([\s\S]+?)-----END CERTIFICATE-----/.exec(cert);
  const der = Buffer.from((derMatch?.[1] ?? '').replace(/\s+/g, ''), 'base64');
  const sha256Pin = createHash('sha256').update(der).digest('hex');
  return { dir, key, cert, sha256Pin };
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      try {
        resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {});
      } catch (e) {
        reject(e);
      }
    });
    req.on('error', reject);
  });
}

async function run() {
  const watchdog = setTimeout(() => {
    console.error('Calibration browser E2E timed out.');
    app.exit(1);
  }, 45_000);

  // Use separately addressed non-localhost HTTPS test IP (host LAN IPv4, NOT localhost/127.0.0.1!)
  const TEST_HOST = pickNonLocalhostBindIp();
  const tlsMaterial = createDisposableHttpsCertForIp(TEST_HOST);
  let server;
  let win;
  const applied = new Map();
  const savedProfiles = [];
  const coordinator = new CalibrationSessionCoordinator({
    applyCompensation: async ({ compensationByEndpointId }) => {
      applied.clear();
      for (const [k, v] of compensationByEndpointId) applied.set(k, v);
    },
    saveCalibrationProfile: async (profile) => {
      savedProfiles.push(profile);
    },
  });

  try {
    await app.whenReady();
    session.defaultSession.setPermissionRequestHandler((_wc, permission, cb) => {
      cb(permission === 'media');
    });
    // Pin ONLY our exact ephemeral test certificate SHA-256 for 127.0.0.2 (never disable TLS!)
    session.defaultSession.setCertificateVerifyProc((request, callback) => {
      if (request.hostname === TEST_HOST && request.certificate?.data) {
        const m = /-----BEGIN CERTIFICATE-----([\s\S]+?)-----END CERTIFICATE-----/.exec(
          request.certificate.data,
        );
        if (m) {
          const fp = createHash('sha256')
            .update(Buffer.from(m[1].replace(/\s+/g, ''), 'base64'))
            .digest('hex');
          if (fp === tlsMaterial.sha256Pin) {
            callback(0);
            return;
          }
        }
      }
      callback(-2);
    });

    server = https.createServer(
      { key: tlsMaterial.key, cert: tlsMaterial.cert },
      async (req, res) => {
        const url = new URL(req.url ?? '/', `https://${TEST_HOST}`);
        const auth = String(req.headers.authorization ?? '');
        const bearer = auth.toLowerCase().startsWith('bearer ') ? auth.slice(7).trim() : '';

        if (url.pathname === '/api/media/overview' || url.pathname === '/api/devices') {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'unauthorized_general_api' }));
          return;
        }

        const webMatch = /^\/api\/media\/calibration\/web\/([^/]+)$/.exec(url.pathname);
        if (webMatch && req.method === 'GET') {
          const sid = decodeURIComponent(webMatch[1]);
          if (!coordinator.getSnapshot(sid)) {
            res.writeHead(404);
            res.end('not_found');
            return;
          }
          res.writeHead(200, {
            'Content-Type': 'text/html; charset=utf-8',
            'Cache-Control': 'no-store',
            'X-Frame-Options': 'DENY',
            'Referrer-Policy': 'no-referrer',
            'X-Content-Type-Options': 'nosniff',
          });
          res.end(renderCalibrationBrowserHtml(sid));
          return;
        }

        const apiMatch = /^\/api\/media\/calibration\/sessions\/([^/]+)(?:\/([^/]+))?$/.exec(
          url.pathname,
        );
        if (apiMatch) {
          const sid = decodeURIComponent(apiMatch[1]);
          const action = apiMatch[2] ?? '';

          if (action === 'claim' && req.method === 'POST') {
            try {
              const body = await readJsonBody(req);
              const claimed = coordinator.claimParticipant(sid, bearer, body);
              res.writeHead(200, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify(claimed));
            } catch (err) {
              const msg = err instanceof Error ? err.message : String(err);
              const code = msg === 'calibration_session_already_claimed' ? 409 : 401;
              res.writeHead(code, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ error: msg }));
            }
            return;
          }

          if (!coordinator.validateScopedToken(sid, bearer)) {
            res.writeHead(401, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'invalid_calibration_token' }));
            return;
          }
          try {
            if (req.method === 'GET' && !action) {
              res.writeHead(200, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify(coordinator.getSnapshot(sid)));
              return;
            }
            const body = await readJsonBody(req);
            let snap;
            if (action === 'connect-mic') snap = coordinator.connectMicrophone(sid, body);
            else if (action === 'ambient') snap = coordinator.reportAmbientNoise(sid, body);
            else if (action === 'probe')
              snap = await coordinator.triggerSpeakerProbe(sid, body.speakerIndex ?? 0);
            else if (action === 'measurement')
              snap = coordinator.recordClientTrialMeasurement(sid, body);
            else if (action === 'apply') snap = await coordinator.applyComputedCompensation(sid);
            else if (action === 'finalize') snap = await coordinator.finalizeAndApply(sid, body);
            else if (action === 'cancel') snap = coordinator.cancelSession(sid, body.reason);
            else {
              res.writeHead(404);
              res.end('unknown_action');
              return;
            }
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify(snap));
            return;
          } catch (err) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
            return;
          }
        }

        res.writeHead(404);
        res.end('not_found');
      },
    );

    await new Promise((resolve) => server.listen(0, TEST_HOST, resolve));
    const port = server.address().port;
    const origin = `https://${TEST_HOST}:${port}`;

    const targets = [
      {
        physicalDeviceId: 'spk-dac',
        endpointId: 'spk-dac:ep',
        label: 'Narnia DAC',
        protocol: 'physical',
        hubId: 'hub-narnia',
        audioBackend: 'coreaudio',
        bluetoothProfile: 'none',
        codec: 'pcm-f32le',
        sampleRate: 48_000,
        channelLayout: '2.0',
      },
      {
        physicalDeviceId: 'spk-bt',
        endpointId: 'spk-bt:ep',
        label: 'Narnia Bluetooth',
        protocol: 'bluetooth',
        hubId: 'hub-narnia',
        audioBackend: 'pipewire',
        bluetoothProfile: 'a2dp',
        codec: 'aac',
        sampleRate: 48_000,
        channelLayout: '2.0',
      },
    ];

    // 1. Create calibration session & verify QR payload + reachable non-localhost HTTPS metadata
    const created = coordinator.createSession({
      routeId: 'route-e2e-https',
      captureMode: 'mobile-browser',
      publicOrigin: origin,
      trialsPerSpeaker: 1,
      targets,
    });
    const sessionId = created.snapshot.sessionId;
    assert.equal(
      created.snapshot.qrReachableFromPhone,
      true,
      'Non-localhost HTTPS origin must be phone-reachable',
    );
    assert.equal(
      created.snapshot.secureContextRequired,
      false,
      'HTTPS origin satisfies secure context',
    );
    const qrModules = QRCode.create(created.snapshot.browserUrl, {
      errorCorrectionLevel: 'M',
    }).modules;
    assert.ok(qrModules.size >= 29, 'QR matrix must encode actual HTTPS browser URL');

    // 2. Open real headless Chromium directly at the non-localhost HTTPS QR URL!
    win = new BrowserWindow({
      show: false,
      width: 430,
      height: 860,
      webPreferences: { contextIsolation: true, nodeIntegration: false },
    });
    await win.loadURL(created.snapshot.browserUrl);

    let initialState = {
      hash: '',
      isSecureContext: false,
      speakers: 0,
      claimed: false,
      openAppHref: '',
    };
    const loadDeadline = Date.now() + 6000;
    while (Date.now() < loadDeadline) {
      initialState = await win.webContents.executeJavaScript(`({
        hash: window.location.hash,
        isSecureContext: window.isSecureContext,
        speakers: document.querySelectorAll('.speaker-item').length,
        claimed: Boolean(window.__hausCalibrationDebug?.isClaimed?.()),
        openAppHref: document.getElementById('btn-open-app')?.getAttribute('href') || '',
      })`);
      if (initialState.speakers === 2 && initialState.claimed) break;
      await new Promise((r) => setTimeout(r, 80));
    }
    assert.equal(
      initialState.isSecureContext,
      true,
      'Non-localhost HTTPS origin must establish real window.isSecureContext',
    );
    assert.equal(
      initialState.hash,
      '',
      'URL fragment token must be stripped via history.replaceState',
    );
    assert.equal(initialState.speakers, 2, 'Mobile browser must display both speakers');
    assert.equal(initialState.claimed, true, 'First browser must claim one-time QR token');
    assert.ok(
      initialState.openAppHref.startsWith('haus://calibrate?'),
      'Open in Haus App handoff link must be configured',
    );

    // 3. Adversarial #18: Second attacker browser trying to reuse the ORIGINAL QR token MUST be rejected!
    const replayClaimRes = await win.webContents.executeJavaScript(`(async () => {
      const r1 = await fetch('/api/media/calibration/sessions/${sessionId}/claim', {
        method: 'POST', headers: { Authorization: 'Bearer ${created.scopedToken}', 'Content-Type': 'application/json' }, body: '{}',
      });
      const r2 = await fetch('/api/media/calibration/sessions/${sessionId}', {
        method: 'GET', headers: { Authorization: 'Bearer ${created.scopedToken}' },
      });
      const r3 = await fetch('/api/media/overview', {
        method: 'GET', headers: { Authorization: 'Bearer ${created.scopedToken}' },
      });
      return { replayClaimStatus: r1.status, replayGetStatus: r2.status, generalApiStatus: r3.status };
    })()`);
    assert.equal(
      replayClaimRes.replayClaimStatus,
      409,
      'Second claim of QR token must fail with HTTP 409',
    );
    assert.equal(
      replayClaimRes.replayGetStatus,
      401,
      'Original QR token must be dead after claim (HTTP 401)',
    );
    assert.equal(
      replayClaimRes.generalApiStatus,
      401,
      'Calibration token must fail on /api/media/overview (HTTP 401)',
    );

    // 4. Start real AudioWorklet microphone capture over HTTPS
    await win.webContents.executeJavaScript(`document.getElementById('btn-start').click()`);
    const micDeadline = Date.now() + 10_000;
    while (Date.now() < micDeadline) {
      const snap = coordinator.getSnapshot(sessionId);
      if (snap?.micConnected && snap?.ambientNoiseDbfs !== undefined) break;
      await new Promise((r) => setTimeout(r, 120));
    }
    const afterMic = coordinator.getSnapshot(sessionId);
    assert.equal(afterMic?.micConnected, true);
    assert.equal(afterMic?.micCapabilities?.captureMechanism, 'audio-worklet');
    assert.equal(typeof afterMic?.ambientNoiseDbfs, 'number');

    // 5. Apply Pass 1 measurements + verification pass -> persists & applies 182.5 ms / 0 ms
    await coordinator.triggerSpeakerProbe(sessionId, 0);
    coordinator.recordClientTrialMeasurement(sessionId, {
      endpointId: 'spk-dac:ep',
      measurement: {
        valid: true,
        delayMs: 14.2,
        delaySamples: 682,
        snrDb: 29,
        confidence: 0.93,
        clipped: false,
        directPathSelected: true,
        sampleRate: 48_000,
        clockDomain: 'browser-audio-context',
      },
    });
    await coordinator.triggerSpeakerProbe(sessionId, 1);
    coordinator.recordClientTrialMeasurement(sessionId, {
      endpointId: 'spk-bt:ep',
      measurement: {
        valid: true,
        delayMs: 196.7,
        delaySamples: 9442,
        snrDb: 25,
        confidence: 0.89,
        clipped: false,
        directPathSelected: true,
        sampleRate: 48_000,
        clockDomain: 'browser-audio-context',
      },
    });
    await coordinator.applyComputedCompensation(sessionId);
    const completed = await coordinator.finalizeAndApply(sessionId, {
      verificationArrivals: [
        { endpointId: 'spk-dac:ep', arrivalMs: 196.9 },
        { endpointId: 'spk-bt:ep', arrivalMs: 196.3 },
      ],
    });
    assert.equal(completed.stage, 'completed');
    assert.equal(completed.verificationPassed, true);
    assert.ok(Math.abs((applied.get('spk-dac:ep') ?? 0) - 182.5) < 0.2);
    assert.equal(applied.get('spk-bt:ep'), 0);

    // 6. Adversarial #22: Verify cancel stops actual browser MediaStreamTracks cleanly!
    const s2 = coordinator.createSession({
      captureMode: 'mobile-browser',
      publicOrigin: origin,
      targets: [targets[0]],
    });
    await win.loadURL(s2.snapshot.browserUrl);
    await new Promise((r) => setTimeout(r, 300));
    await win.webContents.executeJavaScript(`document.getElementById('btn-start').click()`);
    const s2Deadline = Date.now() + 8000;
    while (Date.now() < s2Deadline) {
      if (coordinator.getSnapshot(s2.snapshot.sessionId)?.micConnected) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.equal(coordinator.getSnapshot(s2.snapshot.sessionId)?.micConnected, true);
    await win.webContents.executeJavaScript(`document.getElementById('btn-cancel').click()`);
    await new Promise((r) => setTimeout(r, 350));
    const afterCancel = await win.webContents.executeJavaScript(`({
      micActive: window.__hausCalibrationDebug?.isMicActive?.(),
      tracks: window.__hausCalibrationDebug?.getTrackStates?.(),
    })`);
    assert.equal(coordinator.getSnapshot(s2.snapshot.sessionId)?.stage, 'cancelled');
    assert.equal(afterCancel.micActive, false, 'Cancel must immediately deactivate mic state');
    assert.equal(afterCancel.tracks.length, 0, 'Cancel must release MediaStream tracks');

    console.log(
      JSON.stringify({
        check: 'CALIBRATION_BROWSER_E2E_HTTPS_PASS',
        origin,
        isSecureContext: initialState.isSecureContext,
        qrMatrixSize: qrModules.size,
        captureMechanism: afterMic.micCapabilities.captureMechanism,
        replayClaimStatus: replayClaimRes.replayClaimStatus,
        replayGetStatus: replayClaimRes.replayGetStatus,
        generalApiRejectedStatus: replayClaimRes.generalApiStatus,
        appliedDelaysMs: Object.fromEntries(applied),
        verificationResidualMs: completed.verificationResidualMs,
        savedProfiles: savedProfiles.length,
        cancelMicStopped: !afterCancel.micActive && afterCancel.tracks.length === 0,
      }),
    );

    clearTimeout(watchdog);
    coordinator.dispose();
    win.destroy();
    server.close();
    rmSync(tlsMaterial.dir, { recursive: true, force: true });
    app.exit(0);
  } catch (err) {
    console.error('Calibration browser HTTPS E2E FAILED:', err);
    clearTimeout(watchdog);
    coordinator.dispose();
    win?.destroy();
    server?.close();
    rmSync(tlsMaterial.dir, { recursive: true, force: true });
    app.exit(1);
  }
}

void run();
