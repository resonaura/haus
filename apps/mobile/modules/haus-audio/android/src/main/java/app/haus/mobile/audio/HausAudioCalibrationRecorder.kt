// SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov.
package app.haus.mobile.audio

import android.annotation.SuppressLint
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.AudioTimestamp
import android.media.MediaRecorder
import android.media.audiofx.AcousticEchoCanceler
import android.media.audiofx.AutomaticGainControl
import android.media.audiofx.NoiseSuppressor
import android.os.Build
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.ln
import kotlin.math.log10
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * Real Android `AudioRecord`-based acoustic calibration capture & local matched-filter analyzer.
 * Uses `UNPROCESSED` (API 24+) / `VOICE_RECOGNITION`, explicitly checks & disables AEC/NS/AGC,
 * tracks continuous monotonic sample indices + `AudioTimestamp`, performs all DSP locally inside
 * a bounded transient ring buffer (zero household audio persisted or sent over the JS bridge),
 * and zeroes buffers immediately on stop.
 */
class HausAudioCalibrationRecorder {
  private val running = AtomicBoolean(false)
  private val totalFrames = AtomicLong(0L)
  private val lock = Any()

  private var recorder: AudioRecord? = null
  private var captureThread: Thread? = null
  private var aec: AcousticEchoCanceler? = null
  private var ns: NoiseSuppressor? = null
  private var agc: AutomaticGainControl? = null

  private var sampleRate = 48_000
  private var audioSourceUsed = "unprocessed"
  private var echoCancellationActive = false
  private var noiseSuppressionActive = false
  private var autoGainControlActive = false
  private var processingControlled = false
  private var lastTimestampFrame = 0L
  private var lastTimestampNano = 0L

  // Bounded 6-second mono Float32 transient ring buffer (~1.15 MB), zeroed on stop.
  private val ringCapacity = 48_000 * 6
  private val ring = FloatArray(ringCapacity)
  private var ringWritePos = 0L

  @SuppressLint("MissingPermission")
  fun start(requestedSampleRate: Int = 48_000): Map<String, Any> {
    stop()
    val targetRate = requestedSampleRate.coerceIn(16_000, 96_000)
    val channelMask = AudioFormat.CHANNEL_IN_MONO
    val formatEncoding = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
      AudioFormat.ENCODING_PCM_FLOAT
    } else {
      AudioFormat.ENCODING_PCM_16BIT
    }
    val minBytes = AudioRecord.getMinBufferSize(targetRate, channelMask, formatEncoding)
      .coerceAtLeast(8_192)
    val bufBytes = max(minBytes * 4, 32_768)

    val sources = buildList {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
        add(MediaRecorder.AudioSource.UNPROCESSED to "unprocessed")
      }
      add(MediaRecorder.AudioSource.VOICE_RECOGNITION to "voice-recognition")
      add(MediaRecorder.AudioSource.MIC to "mic-default")
    }

    var opened: AudioRecord? = null
    var chosenSource = "mic-default"
    for ((src, label) in sources) {
      val candidate = try {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
          AudioRecord.Builder()
            .setAudioSource(src)
            .setAudioFormat(
              AudioFormat.Builder()
                .setEncoding(formatEncoding)
                .setSampleRate(targetRate)
                .setChannelMask(channelMask)
                .build()
            )
            .setBufferSizeInBytes(bufBytes)
            .build()
        } else {
          AudioRecord(src, targetRate, channelMask, formatEncoding, bufBytes)
        }
      } catch (_: Exception) {
        null
      }
      if (candidate != null && candidate.state == AudioRecord.STATE_INITIALIZED) {
        opened = candidate
        chosenSource = label
        break
      }
      candidate?.runCatching { release() }
    }

    val active = opened ?: throw IllegalStateException("android_audio_record_init_failed")
    val sessionId = active.audioSessionId
    var aecOn = false
    var nsOn = false
    var agcOn = false

    if (AcousticEchoCanceler.isAvailable()) {
      aec = runCatching {
        AcousticEchoCanceler.create(sessionId)?.apply { enabled = false }
      }.getOrNull()
      aecOn = aec?.enabled ?: false
    }
    if (NoiseSuppressor.isAvailable()) {
      ns = runCatching {
        NoiseSuppressor.create(sessionId)?.apply { enabled = false }
      }.getOrNull()
      nsOn = ns?.enabled ?: false
    }
    if (AutomaticGainControl.isAvailable()) {
      agc = runCatching {
        AutomaticGainControl.create(sessionId)?.apply { enabled = false }
      }.getOrNull()
      agcOn = agc?.enabled ?: false
    }

    synchronized(lock) {
      ring.fill(0f)
      ringWritePos = 0L
      totalFrames.set(0L)
      sampleRate = active.sampleRate
      audioSourceUsed = chosenSource
      echoCancellationActive = aecOn
      noiseSuppressionActive = nsOn
      autoGainControlActive = agcOn
      processingControlled = (chosenSource == "unprocessed" || chosenSource == "voice-recognition") &&
        !aecOn && !nsOn && !agcOn
      lastTimestampFrame = 0L
      lastTimestampNano = System.nanoTime()
    }

    recorder = active
    running.set(true)
    active.startRecording()

    val useFloat = formatEncoding == AudioFormat.ENCODING_PCM_FLOAT
    captureThread = Thread({
      val floatBuf = FloatArray(1024)
      val shortBuf = ShortArray(1024)
      val ts = AudioTimestamp()
      while (running.get() && !Thread.currentThread().isInterrupted) {
        val count = if (useFloat && Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
          active.read(floatBuf, 0, floatBuf.size, AudioRecord.READ_BLOCKING)
        } else {
          val n = active.read(shortBuf, 0, shortBuf.size)
          if (n > 0) {
            for (i in 0 until n) floatBuf[i] = shortBuf[i] / 32768f
          }
          n
        }
        if (count <= 0) break

        synchronized(lock) {
          var pos = ringWritePos
          for (i in 0 until count) {
            ring[(pos % ringCapacity).toInt()] = floatBuf[i]
            pos++
          }
          ringWritePos = pos
          totalFrames.set(pos)
          if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N &&
            active.getTimestamp(ts, AudioTimestamp.TIMEBASE_MONOTONIC) == AudioRecord.SUCCESS
          ) {
            lastTimestampFrame = ts.framePosition
            lastTimestampNano = ts.nanoTime
          }
        }
      }
    }, "haus-calibration-mic").apply { start() }

    return mapOf(
      "active" to true,
      "sampleRate" to sampleRate,
      "channelCount" to 1,
      "audioSource" to audioSourceUsed,
      "echoCancellation" to echoCancellationActive,
      "noiseSuppression" to noiseSuppressionActive,
      "autoGainControl" to autoGainControlActive,
      "processingControlled" to processingControlled,
      "captureMechanism" to "native-mobile",
    )
  }

  fun measureAmbientNoise(durationMs: Int = 800): Map<String, Any> {
    val clampedMs = durationMs.coerceIn(200, 3000)
    if (!running.get()) throw IllegalStateException("calibration_capture_not_running")
    val startPos = totalFrames.get()
    Thread.sleep(clampedMs.toLong())
    val needed = ((clampedMs.toLong() * sampleRate) / 1000L).toInt().coerceIn(512, ringCapacity)
    val pcm = readWindow(startPos, needed)
    var sumSq = 0.0
    var peak = 0f
    for (s in pcm) {
      val a = abs(s)
      if (a > peak) peak = a
      sumSq += s.toDouble() * s.toDouble()
    }
    val rms = sqrt(sumSq / max(1, pcm.size).toDouble())
    val ambientDbfs = if (rms <= 1e-6) -120.0 else max(-120.0, 20.0 * log10(rms))
    val acceptable = ambientDbfs <= -24.0 && peak < 0.98f
    return mapOf(
      "ambientDbfs" to ambientDbfs,
      "peakAmplitude" to peak.toDouble(),
      "clipped" to (peak >= 0.98f),
      "acceptable" to acceptable,
      "sampleCount" to pcm.size,
      "sampleRate" to sampleRate,
      "startSamplePosition" to startPos,
    )
  }

  fun measureChirpArrival(
    windowMs: Int = 1200,
    chirpDurationMs: Int = 180,
    startHz: Double = 400.0,
    endHz: Double = 8000.0,
  ): Map<String, Any> {
    if (!running.get()) throw IllegalStateException("calibration_capture_not_running")
    val clampedWin = windowMs.coerceIn(300, 4000)
    val startPos = totalFrames.get()
    val startNano = System.nanoTime()
    Thread.sleep(clampedWin.toLong())

    val sr = sampleRate
    val captureLen = ((clampedWin.toLong() * sr) / 1000L).toInt().coerceIn(1024, ringCapacity)
    val captured = readWindow(startPos, captureLen)
    val refLen = ((chirpDurationMs.toLong() * sr) / 1000L).toInt().coerceIn(256, captureLen / 2)
    val ref = generateLogChirp(sr, refLen, startHz, endHz)
    return analyzeChirpArrival(captured, ref, sr, startPos, startNano)
  }

  fun stop(): Boolean {
    running.set(false)
    captureThread?.interrupt()
    captureThread = null
    recorder?.runCatching {
      stop()
      release()
    }
    recorder = null
    aec?.runCatching { release() }
    ns?.runCatching { release() }
    agc?.runCatching { release() }
    aec = null
    ns = null
    agc = null
    synchronized(lock) {
      // Zero all transient microphone samples immediately so zero household audio is retained.
      ring.fill(0f)
      ringWritePos = 0L
    }
    return true
  }

  private fun readWindow(fromPos: Long, count: Int): FloatArray {
    synchronized(lock) {
      val availEnd = ringWritePos
      val actualStart = max(fromPos, availEnd - ringCapacity)
      val actualCount = min(count.toLong(), max(0L, availEnd - actualStart)).toInt()
      val out = FloatArray(actualCount)
      for (i in 0 until actualCount) {
        out[i] = ring[((actualStart + i) % ringCapacity).toInt()]
      }
      return out
    }
  }

  private fun generateLogChirp(sr: Int, length: Int, f0: Double, f1: Double): FloatArray {
    val dur = length.toDouble() / sr.toDouble()
    val k = ln(f1 / f0) / dur
    val out = FloatArray(length)
    val fade = min(length / 10, max(16, (sr * 0.008).toInt()))
    for (n in 0 until length) {
      val t = n.toDouble() / sr.toDouble()
      val phase = 2.0 * PI * f0 * ((kotlin.math.exp(k * t) - 1.0) / k)
      var w = 1.0
      if (n < fade) w = 0.5 * (1.0 - cos(PI * n.toDouble() / fade.toDouble()))
      else if (n >= length - fade) w = 0.5 * (1.0 - cos(PI * (length - 1 - n).toDouble() / fade.toDouble()))
      out[n] = (0.35 * w * sin(phase)).toFloat()
    }
    return out
  }

  private fun analyzeChirpArrival(
    captured: FloatArray,
    ref: FloatArray,
    sr: Int,
    startSamplePosition: Long,
    startNano: Long,
  ): Map<String, Any> {
    var peakAmp = 0f
    var clippedCount = 0
    for (s in captured) {
      val a = abs(s)
      if (a > peakAmp) peakAmp = a
      if (a >= 0.985f) clippedCount++
    }
    val clipped = clippedCount >= 8
    val maxLag = max(1, captured.size - ref.size)
    var refEnergy = 0.0
    for (r in ref) refEnergy += r.toDouble() * r.toDouble()
    val invRefNorm = if (refEnergy > 1e-9) 1.0 / sqrt(refEnergy) else 0.0

    // Stride-4 coarse matched filter + exact fine scan around top peak for fast mobile execution
    val coarseStep = 4
    var bestCoarseLag = 0
    var bestCoarseVal = -1.0
    var sumAbs = 0.0
    var countCoarse = 0
    var lag = 0
    while (lag < maxLag) {
      var dot = 0.0
      var sigE = 0.0
      var j = 0
      while (j < ref.size) {
        val c = captured[lag + j].toDouble()
        val r = ref[j].toDouble()
        dot += c * r
        sigE += c * c
        j += 2
      }
      val score = if (sigE > 1e-9) abs(dot) / (sqrt(sigE) * sqrt(refEnergy * 0.5)) else 0.0
      sumAbs += score
      countCoarse++
      if (score > bestCoarseVal) {
        bestCoarseVal = score
        bestCoarseLag = lag
      }
      lag += coarseStep
    }

    // Direct-path search up to 25 ms before global peak, then exact sample-level refinement
    val directSearchStart = max(0, bestCoarseLag - (sr * 25) / 1000)
    val fineStart = max(0, directSearchStart)
    val fineEnd = min(maxLag - 1, bestCoarseLag + 16)
    var bestLag = bestCoarseLag
    var bestScore = 0.0
    val fineScores = DoubleArray(max(1, fineEnd - fineStart + 1))
    for (l in fineStart..fineEnd) {
      var dot = 0.0
      var sigE = 0.0
      for (j in ref.indices) {
        val c = captured[l + j].toDouble()
        dot += c * ref[j].toDouble()
        sigE += c * c
      }
      val score = if (sigE > 1e-9) abs(dot) * invRefNorm / sqrt(sigE) else 0.0
      fineScores[l - fineStart] = score
      if (score > bestScore) {
        bestScore = score
        bestLag = l
      }
    }

    // First-arrival direct-path candidate >= 65% of global peak before main peak
    val directThresh = bestScore * 0.65
    var chosenLag = bestLag
    for (l in fineStart until bestLag) {
      val idx = l - fineStart
      if (idx > 0 && idx + 1 < fineScores.size) {
        val sc = fineScores[idx]
        if (sc >= directThresh && sc >= fineScores[idx - 1] && sc >= fineScores[idx + 1]) {
          chosenLag = l
          break
        }
      }
    }

    // Parabolic sub-sample peak interpolation
    var refinedLag = chosenLag.toDouble()
    val cIdx = chosenLag - fineStart
    if (cIdx > 0 && cIdx + 1 < fineScores.size) {
      val y0 = fineScores[cIdx - 1]
      val y1 = fineScores[cIdx]
      val y2 = fineScores[cIdx + 1]
      val denom = y0 - 2.0 * y1 + y2
      if (abs(denom) > 1e-9) {
        refinedLag += (0.5 * (y0 - y2) / denom).coerceIn(-0.5, 0.5)
      }
    }

    val noiseFloor = if (countCoarse > 0) max(1e-5, sumAbs / countCoarse.toDouble()) else 1e-5
    val snrDb = 20.0 * log10(max(1e-5, bestScore / noiseFloor))
    val accepted = !clipped && snrDb >= 10.0 && bestScore >= 0.12
    val rawConf = ((snrDb - 6.0) / 24.0).coerceIn(0.0, 0.95)
    val confidence = if (processingControlled) rawConf else min(rawConf, 0.65)
    val arrivalMs = (refinedLag / sr.toDouble()) * 1000.0

    return mapOf(
      "accepted" to accepted,
      "arrivalOffsetMs" to arrivalMs,
      "arrivalSamplePosition" to (startSamplePosition.toDouble() + refinedLag),
      "captureStartSamplePosition" to startSamplePosition,
      "sampleRate" to sr,
      "snrDb" to snrDb,
      "peakCorrelation" to bestScore,
      "peakAmplitude" to peakAmp.toDouble(),
      "clipped" to clipped,
      "confidence" to confidence,
      "processingControlled" to processingControlled,
      "hostTimestampNs" to lastTimestampNano,
      "windowStartNano" to startNano,
      "rejectedReason" to when {
        clipped -> "microphone_clipped"
        snrDb < 10.0 || bestScore < 0.12 -> "insufficient_signal_snr"
        else -> ""
      },
    )
  }
}
