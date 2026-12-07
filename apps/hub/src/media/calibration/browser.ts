/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/**
 * Renders the zero-install, mobile-first HTTPS browser acoustic calibration page served at
 * `/api/media/calibration/web/:sessionId` (iOS Safari, Android Chrome, desktop browsers).
 * Claims the one-time QR token via `POST /claim`, offers explicit "Open in Haus App" handoff
 * without redirect loops, captures continuous AudioWorklet PCM with audio-clock sample indices,
 * runs post-apply verification, and stops microphone tracks on cancel, backgrounding, or exit.
 */
export function renderCalibrationBrowserHtml(sessionId: string): string {
  const safeId = escapeHtml(sessionId);
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover" />
  <title>Haus Acoustic Calibration</title>
  <style>
    :root{color-scheme:dark;--bg:#0b0c0f;--card:#15171d;--border:rgba(255,255,255,.09);--text:#f5f5f7;--muted:#9898a6;--accent:#0a84ff;--ok:#30d158;--warn:#ffd60a;--danger:#ff453a}
    *{box-sizing:border-box}
    body{margin:0;min-height:100dvh;font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text","Segoe UI",Roboto,sans-serif;background:var(--bg);color:var(--text);display:flex;justify-content:center;padding:20px 16px 36px}
    main{width:100%;max-width:440px;display:flex;flex-direction:column;gap:16px}
    .card{background:var(--card);border:1px solid var(--border);border-radius:18px;padding:20px}
    .eyebrow{font-size:11px;font-weight:600;letter-spacing:.08em;text-transform:uppercase;color:var(--muted);margin-bottom:6px}
    h1{font-size:24px;font-weight:600;margin:0 0 8px;letter-spacing:-.02em}
    p{font-size:14px;line-height:1.5;color:var(--muted);margin:0}
    .pill-row{display:flex;flex-wrap:wrap;gap:8px;margin-top:12px}
    .pill{display:inline-flex;align-items:center;gap:6px;font-size:12px;font-weight:500;padding:5px 10px;border-radius:999px;background:rgba(255,255,255,.06);color:var(--text)}
    .pill.rec{background:rgba(255,69,58,.18);color:#ff6961}.pill.ok{background:rgba(48,209,88,.16);color:var(--ok)}.pill.warn{background:rgba(255,214,10,.16);color:var(--warn)}
    .dot{width:8px;height:8px;border-radius:50%;background:currentColor}
    .meter-track{height:8px;border-radius:999px;background:rgba(255,255,255,.08);overflow:hidden;margin-top:10px}
    .meter-fill{height:100%;width:0%;background:linear-gradient(90deg,var(--ok),var(--warn),var(--danger));transition:width 80ms linear}
    .speaker-list{display:flex;flex-direction:column;gap:8px;margin-top:12px}
    .speaker-item{display:flex;align-items:center;justify-content:space-between;padding:10px 12px;border-radius:12px;background:rgba(255,255,255,.04);font-size:14px}
    .actions{display:flex;flex-direction:column;gap:10px;margin-top:14px}
    button,a.btn{border:0;border-radius:12px;padding:14px 16px;font-size:15px;font-weight:600;cursor:pointer;text-align:center;text-decoration:none;display:block}
    button.primary,a.btn.primary{background:var(--accent);color:#fff}button.secondary,a.btn.secondary{background:rgba(255,255,255,.09);color:var(--text)}button.danger{background:rgba(255,69,58,.18);color:#ff6961}button:disabled{opacity:.45;cursor:not-allowed}
    .notice{font-size:13px;padding:12px;border-radius:12px;background:rgba(255,214,10,.1);color:var(--warn);display:none;margin-top:10px}.notice.show{display:block}
  </style>
</head>
<body>
  <main>
    <section class="card">
      <div class="eyebrow">Haus Audio Calibration</div>
      <h1 id="stage-title">Align Your Speakers</h1>
      <p id="stage-desc">Hold your phone at your listening position. Haus listens briefly to short test chimes to align speaker arrival timing. Audio stays on this device and is never stored.</p>
      <div class="pill-row">
        <span class="pill" id="session-pill">Session ${safeId.slice(0, 12)}</span>
        <span class="pill rec" id="rec-pill" style="display:none"><span class="dot"></span>Microphone Active</span>
        <span class="pill" id="dsp-pill" style="display:none"></span>
      </div>
      <div id="secure-warning" class="notice">Browser microphone capture requires a trusted HTTPS connection. Open this calibration session over HTTPS or in the Haus mobile app.</div>
      <div id="error-box" class="notice" style="background:rgba(255,69,58,.14);color:#ff6961"></div>
    </section>
    <section class="card">
      <div class="eyebrow">Listening Position</div>
      <div style="display:flex;justify-content:space-between;font-size:13px"><span>Ambient noise level</span><span id="noise-readout">-- dBFS</span></div>
      <div class="meter-track"><div class="meter-fill" id="noise-fill"></div></div>
      <div class="speaker-list" id="speaker-list"></div>
      <div class="actions">
        <a id="btn-open-app" class="btn secondary" href="#" style="display:none">Open in Haus App</a>
        <button id="btn-start" class="primary" type="button">Continue in Browser &amp; Allow Mic</button>
        <button id="btn-measure" class="secondary" type="button" style="display:none">Measure Speakers</button>
        <button id="btn-cancel" class="danger" type="button">Stop &amp; Cancel</button>
      </div>
    </section>
  </main>
  <script>
  (() => {
    const SESSION_ID = ${JSON.stringify(sessionId)};
    const hashParams = new URLSearchParams(window.location.hash.replace(/^#/, ''));
    const queryParams = new URLSearchParams(window.location.search);
    const INITIAL_TOKEN = hashParams.get('token') || queryParams.get('token') || '';
    if (window.location.hash) history.replaceState(null, '', window.location.pathname);

    let activeToken = INITIAL_TOKEN;
    let claimed = false;
    const $ = (id) => document.getElementById(id);
    const recPill = $('rec-pill'), dspPill = $('dsp-pill'), stageTitle = $('stage-title'), stageDesc = $('stage-desc');
    const noiseReadout = $('noise-readout'), noiseFill = $('noise-fill'), speakerList = $('speaker-list');
    const btnStart = $('btn-start'), btnMeasure = $('btn-measure'), btnCancel = $('btn-cancel'), btnOpenApp = $('btn-open-app'), errorBox = $('error-box');

    if (!window.isSecureContext) {
      $('secure-warning').classList.add('show');
    }
    if (INITIAL_TOKEN) {
      btnOpenApp.href = 'haus://calibrate?session=' + encodeURIComponent(SESSION_ID) + '&hub=' + encodeURIComponent(location.origin) + '&token=' + encodeURIComponent(INITIAL_TOKEN);
      btnOpenApp.style.display = 'block';
    }

    let audioCtx = null, mediaStream = null, workletNode = null;
    let ringBuffer = new Float32Array(48000 * 4), ringWritePos = 0, totalSamples = 0;
    let latestSnapshot = null, pollTimer = null, micActive = false;

    function showError(msg) {
      if (!msg) { errorBox.classList.remove('show'); errorBox.textContent = ''; return; }
      errorBox.textContent = msg; errorBox.classList.add('show');
    }

    async function api(path, method = 'GET', body) {
      const res = await fetch('/api/media/calibration/sessions/' + encodeURIComponent(SESSION_ID) + path, {
        method,
        headers: { 'Authorization': 'Bearer ' + activeToken, ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
      if (!res.ok) {
        let code = 'HTTP ' + res.status;
        try { const j = await res.json(); if (j && j.error) code = j.error + ' (' + res.status + ')'; } catch {}
        const err = new Error(code);
        err.status = res.status;
        throw err;
      }
      return res.json();
    }

    async function claimIfNeeded() {
      if (claimed) return latestSnapshot;
      const res = await api('/claim', 'POST', { clientKind: 'mobile-browser', deviceLabel: navigator.userAgent.slice(0, 64) });
      activeToken = res.participantToken;
      claimed = true;
      btnOpenApp.style.display = 'none';
      renderSnapshot(res.snapshot);
      return res.snapshot;
    }

    function pushAudioSamples(chunk) {
      let sq = 0;
      for (let i = 0; i < chunk.length; i++) {
        const s = chunk[i]; sq += s * s;
        ringBuffer[ringWritePos % ringBuffer.length] = s;
        ringWritePos++; totalSamples++;
      }
      const dbfs = 20 * Math.log10(Math.max(1e-6, Math.sqrt(sq / Math.max(1, chunk.length))));
      noiseReadout.textContent = dbfs.toFixed(1) + ' dBFS';
      noiseFill.style.width = Math.max(0, Math.min(100, ((dbfs + 75) / 70) * 100)).toFixed(0) + '%';
    }

    function snapshotRecentSamples(count) {
      const n = Math.min(count, Math.min(totalSamples, ringBuffer.length));
      const out = new Float32Array(n), start = ringWritePos - n;
      for (let i = 0; i < n; i++) out[i] = ringBuffer[(start + i) % ringBuffer.length];
      return { samples: out, startSamplePos: start };
    }

    function buildReferenceChirp(spec, sampleRate) {
      const total = Math.max(64, Math.round((sampleRate * spec.durationMs) / 1000));
      const out = new Float32Array(total), f1 = spec.startHz || 250, f2 = Math.min(sampleRate * 0.42, spec.endHz || 4500);
      const T = total / sampleRate, k = Math.log(f2 / f1);
      for (let n = 0; n < total; n++) {
        const t = n / sampleRate;
        const phase = (2 * Math.PI * f1 * T * (Math.exp((k * t) / T) - 1)) / k;
        const hann = 0.5 * (1 - Math.cos((2 * Math.PI * n) / Math.max(1, total - 1)));
        out[n] = Math.sin(phase) * hann * (spec.amplitudeLinear || 0.125);
      }
      return out;
    }

    function localMatchedFilterDelay(ref, captured, startSamplePos, sampleRate, processingControlled) {
      let clipped = 0;
      for (let i = 0; i < captured.length; i++) if (Math.abs(captured[i]) >= 0.985) clipped++;
      if (clipped / Math.max(1, captured.length) > 0.002) {
        return { valid: false, delayMs: 0, delaySamples: 0, snrDb: 0, confidence: 0, clipped: true, directPathSelected: false, clockDomain: 'browser-audio-context', sampleRate, rejectionReason: 'microphone_clipping' };
      }
      let refE = 0; for (let i = 0; i < ref.length; i++) refE += ref[i] * ref[i];
      const maxLag = Math.max(0, captured.length - ref.length);
      let bestLag = 0, bestCorr = -1, sumSq = 0, count = 0;
      for (let lag = 0; lag <= maxLag; lag += 4) {
        let dot = 0, segE = 0;
        for (let i = 0; i < ref.length; i += 2) { const y = captured[lag + i]; dot += ref[i] * y; segE += y * y; }
        const corr = dot / Math.sqrt(Math.max(1e-12, refE * 0.5 * segE));
        sumSq += corr * corr; count++;
        if (corr > bestCorr) { bestCorr = corr; bestLag = lag; }
      }
      for (let lag = Math.max(0, bestLag - 4); lag <= Math.min(maxLag, bestLag + 4); lag++) {
        let dot = 0, segE = 0;
        for (let i = 0; i < ref.length; i++) { const y = captured[lag + i]; dot += ref[i] * y; segE += y * y; }
        const corr = dot / Math.sqrt(Math.max(1e-12, refE * segE));
        if (corr > bestCorr) { bestCorr = corr; bestLag = lag; }
      }
      const snrDb = 20 * Math.log10(Math.max(1e-6, Math.abs(bestCorr) / Math.max(1e-6, Math.sqrt(sumSq / Math.max(1, count)))));
      const valid = snrDb >= 10 && bestCorr >= 0.18;
      let conf = valid ? Math.min(0.95, Math.max(0.35, (snrDb - 5) / 25)) : 0;
      if (!processingControlled) conf = Math.min(conf, 0.72);
      return {
        valid, delayMs: Number(((bestLag / sampleRate) * 1000).toFixed(3)), delaySamples: bestLag,
        captureStartSamplePosition: startSamplePos, arrivalSamplePosition: startSamplePos + bestLag,
        sampleRate, clockDomain: 'browser-audio-context',
        snrDb: Number(snrDb.toFixed(2)), confidence: Number(conf.toFixed(3)), clipped: false, directPathSelected: true,
        ...(valid ? {} : { rejectionReason: 'low_snr' }),
      };
    }

    function stopMicrophone() {
      micActive = false; recPill.style.display = 'none';
      if (workletNode) { try { workletNode.disconnect(); } catch {} workletNode = null; }
      if (mediaStream) { for (const t of mediaStream.getTracks()) t.stop(); mediaStream = null; }
      if (audioCtx) { try { audioCtx.close(); } catch {} audioCtx = null; }
      ringBuffer.fill(0);
    }

    window.__hausCalibrationDebug = {
      isMicActive: () => micActive,
      getTrackStates: () => mediaStream ? mediaStream.getTracks().map((t) => t.readyState) : [],
      isClaimed: () => claimed,
    };

    function renderSnapshot(snap) {
      latestSnapshot = snap;
      const titles = {
        'waiting-for-mic': 'Ready to Measure', 'ambient-check': 'Checking Room Noise',
        'speaker-identify': 'Identifying Speakers', 'measuring': 'Measuring Speaker Timing',
        'verifying': 'Verifying Alignment', 'completed': 'Calibration Complete',
        'cancelled': 'Calibration Cancelled', 'failed': 'Calibration Rolled Back',
      };
      stageTitle.textContent = titles[snap.stage] || 'Haus Calibration';
      if (snap.stage === 'completed') {
        stageDesc.textContent = 'Speaker timing offsets verified and applied. Residual alignment: ' + (snap.verificationResidualMs ?? 0) + ' ms.';
        stopMicrophone(); btnStart.style.display = 'none'; btnMeasure.style.display = 'none';
      } else if (snap.stage === 'cancelled' || snap.stage === 'failed') {
        stageDesc.textContent = snap.stage === 'failed' ? 'Verification did not improve alignment; previous delays were restored.' : 'Session ended. Microphone capture is stopped.';
        stopMicrophone(); btnStart.disabled = true; btnMeasure.style.display = 'none';
      }
      showError(snap.stage !== 'completed' ? snap.errorMessage : '');
      speakerList.innerHTML = '';
      for (const t of snap.targets || []) {
        const row = document.createElement('div'); row.className = 'speaker-item';
        const badge = t.status === 'measured' ? ('+' + (t.computedCompensationDelayMs ?? t.measuredRelativeMs ?? 0) + ' ms') : t.status;
        row.innerHTML = '<span>' + t.label.replace(/</g, '&lt;') + '</span><span style="color:var(--muted);font-size:12px">' + badge + '</span>';
        speakerList.appendChild(row);
      }
    }

    async function runGuidedMeasurements() {
      if (!latestSnapshot || !audioCtx) return;
      btnMeasure.disabled = true;
      const sr = audioCtx.sampleRate || 48000;
      const ref = buildReferenceChirp(latestSnapshot.chirpSpec, sr);
      const processingControlled = Boolean(latestSnapshot.micCapabilities && latestSnapshot.micCapabilities.processingControlled);
      for (let i = 0; i < latestSnapshot.targets.length; i++) {
        const target = latestSnapshot.targets[i];
        if (target.status === 'measured') continue;
        const trials = Math.min(3, latestSnapshot.chirpSpec.trialsPerSpeaker || 2);
        for (let tr = 0; tr < trials; tr++) {
          const startSample = totalSamples;
          await api('/probe', 'POST', { speakerIndex: i });
          await new Promise((r) => setTimeout(r, 360));
          const cap = snapshotRecentSamples(Math.max(ref.length + 1024, totalSamples - startSample));
          const meas = localMatchedFilterDelay(ref, cap.samples, cap.startSamplePos, sr, processingControlled);
          const nextSnap = await api('/measurement', 'POST', { endpointId: target.endpointId, measurement: meas });
          renderSnapshot(nextSnap);
          if (nextSnap.stage === 'cancelled') return;
        }
      }
      const appliedSnap = await api('/apply', 'POST', {});
      renderSnapshot(appliedSnap);
      const verificationArrivals = [];
      for (let i = 0; i < appliedSnap.targets.length; i++) {
        const target = appliedSnap.targets[i];
        const startSample = totalSamples;
        await api('/probe', 'POST', { speakerIndex: i });
        await new Promise((r) => setTimeout(r, 360));
        const cap = snapshotRecentSamples(Math.max(ref.length + 1024, totalSamples - startSample));
        const meas = localMatchedFilterDelay(ref, cap.samples, cap.startSamplePos, sr, processingControlled);
        if (meas.valid) verificationArrivals.push({ endpointId: target.endpointId, arrivalMs: meas.delayMs });
      }
      renderSnapshot(await api('/finalize', 'POST', { verificationArrivals }));
    }

    btnStart.addEventListener('click', async () => {
      showError(''); btnStart.disabled = true;
      try {
        await claimIfNeeded();
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error('Microphone API unavailable.');
        mediaStream = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 },
          video: false,
        });
        const track = mediaStream.getAudioTracks()[0];
        const s = track && typeof track.getSettings === 'function' ? track.getSettings() : {};
        const ec = s.echoCancellation === undefined ? 'unknown' : Boolean(s.echoCancellation);
        const ns = s.noiseSuppression === undefined ? 'unknown' : Boolean(s.noiseSuppression);
        const agc = s.autoGainControl === undefined ? 'unknown' : Boolean(s.autoGainControl);
        const processingControlled = ec === false && ns === false && agc === false;

        audioCtx = new (window.AudioContext || window.webkitAudioContext)();
        if (audioCtx.state === 'suspended' && typeof audioCtx.resume === 'function') {
          await audioCtx.resume();
        }
        const source = audioCtx.createMediaStreamSource(mediaStream);
        let captureMechanism = 'script-processor';
        if (audioCtx.audioWorklet && typeof Blob !== 'undefined') {
          const code = 'class P extends AudioWorkletProcessor{process(i){if(i[0]&&i[0][0]){this.port.postMessage(i[0][0].slice(0));}return true;}}registerProcessor("haus-cal",P);';
          const blobUrl = URL.createObjectURL(new Blob([code], { type: 'application/javascript' }));
          try {
            await audioCtx.audioWorklet.addModule(blobUrl);
            workletNode = new AudioWorkletNode(audioCtx, 'haus-cal');
            workletNode.port.onmessage = (ev) => pushAudioSamples(ev.data);
            source.connect(workletNode);
            captureMechanism = 'audio-worklet';
          } finally { URL.revokeObjectURL(blobUrl); }
        } else {
          const proc = audioCtx.createScriptProcessor(2048, 1, 1);
          proc.onaudioprocess = (ev) => pushAudioSamples(ev.inputBuffer.getChannelData(0));
          source.connect(proc); proc.connect(audioCtx.destination); workletNode = proc;
        }

        micActive = true; recPill.style.display = 'inline-flex';
        dspPill.style.display = 'inline-flex';
        dspPill.className = 'pill ' + (processingControlled ? 'ok' : 'warn');
        dspPill.textContent = processingControlled ? 'Raw Mic Capture Verified' : 'Browser Mic DSP Active (Lower Precision)';

        renderSnapshot(await api('/connect-mic', 'POST', {
          micLabel: (track && track.label) || 'Phone Microphone', captureMode: 'mobile-browser',
          capabilities: {
            sampleRate: audioCtx.sampleRate || 48000, channelCount: 1,
            echoCancellation: ec, noiseSuppression: ns, autoGainControl: agc,
            processingControlled, captureMechanism, userAgent: navigator.userAgent,
          },
        }));

        await new Promise((r) => setTimeout(r, 320));
        const amb = snapshotRecentSamples(Math.round((audioCtx.sampleRate || 48000) * 0.25)).samples;
        let sq = 0; for (let i = 0; i < amb.length; i++) sq += amb[i] * amb[i];
        const rmsDbfs = 20 * Math.log10(Math.max(1e-6, Math.sqrt(sq / Math.max(1, amb.length))));
        renderSnapshot(await api('/ambient', 'POST', {
          rmsDbfs: Number(rmsDbfs.toFixed(1)), acceptable: rmsDbfs <= -18,
          ...(rmsDbfs > -18 ? { reason: 'Room is noisy; try a quieter moment.' } : {}),
        }));
        btnStart.style.display = 'none'; btnMeasure.style.display = 'block'; btnMeasure.disabled = false;
      } catch (err) {
        stopMicrophone(); btnStart.disabled = false;
        showError(err && err.message ? err.message : 'Unable to start microphone.');
      }
    });

    btnMeasure.addEventListener('click', () => {
      runGuidedMeasurements().catch((err) => { showError(err && err.message ? err.message : 'Measurement failed.'); btnMeasure.disabled = false; });
    });
    btnCancel.addEventListener('click', async () => {
      stopMicrophone();
      try { renderSnapshot(await api('/cancel', 'POST', { reason: 'cancelled_from_phone' })); } catch {}
    });

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState !== 'visible' && micActive) stopMicrophone();
    });
    window.addEventListener('pagehide', stopMicrophone);
    window.addEventListener('beforeunload', stopMicrophone);

    async function bootstrap() {
      if (!activeToken) { showError('Missing calibration credential. Scan a fresh QR code.'); btnStart.disabled = true; return; }
      try {
        await claimIfNeeded();
      } catch (err) {
        btnStart.disabled = true;
        showError(err && err.message ? err.message : 'Session expired or already claimed.');
      }
    }
    bootstrap();
    pollTimer = setInterval(() => {
      if (latestSnapshot && (latestSnapshot.stage === 'completed' || latestSnapshot.stage === 'cancelled' || latestSnapshot.stage === 'failed')) { clearInterval(pollTimer); return; }
      if (!micActive && claimed) api('', 'GET').then(renderSnapshot).catch(() => undefined);
    }, 2000);
  })();
  </script>
</body>
</html>`;
}
