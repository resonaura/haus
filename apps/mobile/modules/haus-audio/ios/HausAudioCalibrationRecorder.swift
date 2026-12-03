// SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov.
import AVFoundation
import Foundation

/// Real iOS `AVAudioEngine` + `AVAudioSession(.measurement)` acoustic calibration recorder
/// and local matched-filter analyzer. Keeps all microphone PCM inside a bounded 6-second
/// transient ring buffer (never persisted or sent over the JS bridge), tracks continuous
/// `AVAudioTime` sample and host timestamps, stops cleanly on interruption/route loss,
/// and zeroes audio buffers immediately on stop.
final class HausAudioCalibrationRecorder {
  private let lock = NSLock()
  private var engine: AVAudioEngine?
  private var running = false
  private var interrupted = false

  private let ringCapacity = 48_000 * 6
  private var ring: [Float]
  private var ringWritePos: Int64 = 0
  private var totalFrames: Int64 = 0

  private var sampleRate: Int = 48_000
  private var processingControlled = false
  private var inputRouteName = "iPhone Microphone"
  private var lastHostTimeNs: Int64 = 0
  private var lastSampleTime: Int64 = 0

  private var interruptionObserver: NSObjectProtocol?
  private var routeObserver: NSObjectProtocol?

  init() {
    self.ring = Array(repeating: 0.0, count: ringCapacity)
  }

  deinit {
    _ = stop()
  }

  func start(requestedSampleRate: Int = 48_000) throws -> [String: Any] {
    _ = stop()
    let session = AVAudioSession.sharedInstance()
    guard session.recordPermission == .granted else {
      throw NSError(
        domain: "HausAudioCalibration",
        code: 403,
        userInfo: [NSLocalizedDescriptionKey: "microphone_permission_denied"]
      )
    }

    let clampedRate = Double(max(16_000, min(96_000, requestedSampleRate)))
    try session.setCategory(
      .playAndRecord,
      mode: .measurement,
      options: [.defaultToSpeaker, .allowBluetoothA2DP]
    )
    try? session.setPreferredSampleRate(clampedRate)
    try? session.setPreferredIOBufferDuration(0.01)
    try session.setActive(true, options: [])

    let audioEngine = AVAudioEngine()
    let inputNode = audioEngine.inputNode
    let hwFormat = inputNode.outputFormat(forBus: 0)
    let actualRate = Int(hwFormat.sampleRate > 0 ? hwFormat.sampleRate : (session.sampleRate > 0 ? session.sampleRate : 48_000))
    let tapFormat = AVAudioFormat(
      commonFormat: .pcmFormatFloat32,
      sampleRate: Double(actualRate),
      channels: 1,
      interleaved: false
    ) ?? hwFormat

    let routePort = session.currentRoute.inputs.first
    let routeLabel = routePort?.portName ?? "iOS Microphone"
    let isMeasurementMode = session.mode == .measurement

    lock.lock()
    for i in 0..<ringCapacity { ring[i] = 0.0 }
    ringWritePos = 0
    totalFrames = 0
    sampleRate = actualRate
    inputRouteName = routeLabel
    processingControlled = isMeasurementMode
    interrupted = false
    running = true
    lastHostTimeNs = currentMonotonicNs()
    lastSampleTime = 0
    lock.unlock()

    installObservers()

    inputNode.installTap(onBus: 0, bufferSize: 1024, format: tapFormat) { [weak self] buffer, when in
      guard let self = self else { return }
      guard let channelData = buffer.floatChannelData else { return }
      let frameCount = Int(buffer.frameLength)
      if frameCount <= 0 { return }
      let samples = channelData[0]
      let hostNs = self.hostTimeToNs(when.hostTime)
      let samplePos = when.isSampleTimeValid ? when.sampleTime : 0

      self.lock.lock()
      if self.running {
        var pos = self.ringWritePos
        let cap = Int64(self.ringCapacity)
        for i in 0..<frameCount {
          self.ring[Int(pos % cap)] = samples[i]
          pos += 1
        }
        self.ringWritePos = pos
        self.totalFrames = pos
        self.lastHostTimeNs = hostNs > 0 ? hostNs : self.currentMonotonicNs()
        self.lastSampleTime = samplePos
      }
      self.lock.unlock()
    }

    audioEngine.prepare()
    try audioEngine.start()
    engine = audioEngine

    return [
      "active": true,
      "sampleRate": actualRate,
      "channelCount": 1,
      "audioSource": isMeasurementMode ? "ios-measurement" : "ios-default",
      "inputRouteName": routeLabel,
      "echoCancellation": false,
      "noiseSuppression": false,
      "autoGainControl": false,
      "processingControlled": isMeasurementMode,
      "captureMechanism": "native-mobile",
    ]
  }

  func measureAmbientNoise(durationMs: Int = 800) throws -> [String: Any] {
    let clampedMs = max(200, min(3000, durationMs))
    let (isRunning, startPos, sr) = snapshotState()
    guard isRunning else {
      throw NSError(
        domain: "HausAudioCalibration",
        code: 409,
        userInfo: [NSLocalizedDescriptionKey: "calibration_capture_not_running"]
      )
    }

    Thread.sleep(forTimeInterval: Double(clampedMs) / 1000.0)
    let needed = max(512, min(ringCapacity, (clampedMs * sr) / 1000))
    let pcm = readWindow(fromPos: startPos, count: needed)

    var sumSq: Double = 0.0
    var peak: Float = 0.0
    for s in pcm {
      let a = abs(s)
      if a > peak { peak = a }
      sumSq += Double(s) * Double(s)
    }
    let rms = sqrt(sumSq / Double(max(1, pcm.count)))
    let ambientDbfs = rms <= 1e-6 ? -120.0 : max(-120.0, 20.0 * log10(rms))
    let acceptable = ambientDbfs <= -24.0 && peak < 0.98

    return [
      "ambientDbfs": ambientDbfs,
      "peakAmplitude": Double(peak),
      "clipped": peak >= 0.98,
      "acceptable": acceptable,
      "sampleCount": pcm.count,
      "sampleRate": sr,
      "startSamplePosition": startPos,
    ]
  }

  func measureChirpArrival(
    windowMs: Int = 1200,
    chirpDurationMs: Int = 180,
    startHz: Double = 250.0,
    endHz: Double = 4500.0
  ) throws -> [String: Any] {
    let (isRunning, startPos, sr) = snapshotState()
    guard isRunning else {
      throw NSError(
        domain: "HausAudioCalibration",
        code: 409,
        userInfo: [NSLocalizedDescriptionKey: "calibration_capture_not_running"]
      )
    }
    let clampedWin = max(300, min(4000, windowMs))
    let startNano = currentMonotonicNs()
    Thread.sleep(forTimeInterval: Double(clampedWin) / 1000.0)

    let captureLen = max(1024, min(ringCapacity, (clampedWin * sr) / 1000))
    let captured = readWindow(fromPos: startPos, count: captureLen)
    let refLen = max(256, min(captureLen / 2, (chirpDurationMs * sr) / 1000))
    let ref = generateLogChirp(sampleRate: sr, length: refLen, f0: startHz, f1: endHz)
    return analyzeChirpArrival(
      captured: captured,
      ref: ref,
      sr: sr,
      startSamplePosition: startPos,
      startNano: startNano
    )
  }

  func stop() -> Bool {
    removeObservers()
    if let audioEngine = engine {
      audioEngine.inputNode.removeTap(onBus: 0)
      audioEngine.stop()
      engine = nil
    }
    lock.lock()
    running = false
    for i in 0..<ringCapacity { ring[i] = 0.0 }
    ringWritePos = 0
    lock.unlock()
    try? AVAudioSession.sharedInstance().setActive(false, options: [.notifyOthersOnDeactivation])
    return true
  }

  private func installObservers() {
    removeObservers()
    let nc = NotificationCenter.default
    interruptionObserver = nc.addObserver(
      forName: AVAudioSession.interruptionNotification,
      object: AVAudioSession.sharedInstance(),
      queue: nil
    ) { [weak self] note in
      guard let self = self else { return }
      if let typeVal = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
         typeVal == AVAudioSession.InterruptionType.began.rawValue {
        self.lock.lock()
        self.interrupted = true
        self.lock.unlock()
        _ = self.stop()
      }
    }
    routeObserver = nc.addObserver(
      forName: AVAudioSession.routeChangeNotification,
      object: AVAudioSession.sharedInstance(),
      queue: nil
    ) { [weak self] note in
      guard let self = self else { return }
      if let reasonVal = note.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt,
         reasonVal == AVAudioSession.RouteChangeReason.oldDeviceUnavailable.rawValue {
        _ = self.stop()
      }
    }
  }

  private func removeObservers() {
    let nc = NotificationCenter.default
    if let obs = interruptionObserver { nc.removeObserver(obs); interruptionObserver = nil }
    if let obs = routeObserver { nc.removeObserver(obs); routeObserver = nil }
  }

  private func snapshotState() -> (Bool, Int64, Int) {
    lock.lock()
    defer { lock.unlock() }
    return (running && !interrupted, totalFrames, sampleRate)
  }

  private func readWindow(fromPos: Int64, count: Int) -> [Float] {
    lock.lock()
    defer { lock.unlock() }
    let availEnd = ringWritePos
    let actualStart = max(fromPos, availEnd - Int64(ringCapacity))
    let actualCount = Int(min(Int64(count), max(0, availEnd - actualStart)))
    var out = Array(repeating: Float(0.0), count: actualCount)
    let cap = Int64(ringCapacity)
    for i in 0..<actualCount {
      out[i] = ring[Int((actualStart + Int64(i)) % cap)]
    }
    return out
  }

  private func generateLogChirp(sampleRate sr: Int, length: Int, f0: Double, f1: Double) -> [Float] {
    let dur = Double(length) / Double(sr)
    let clampedF1 = min(Double(sr) * 0.42, max(f0 + 50.0, f1))
    let k = log(clampedF1 / f0) / dur
    var out = Array(repeating: Float(0.0), count: length)
    let fade = min(length / 10, max(16, Int(Double(sr) * 0.008)))
    for n in 0..<length {
      let t = Double(n) / Double(sr)
      let phase = 2.0 * Double.pi * f0 * ((exp(k * t) - 1.0) / k)
      var w = 1.0
      if n < fade {
        w = 0.5 * (1.0 - cos(Double.pi * Double(n) / Double(fade)))
      } else if n >= length - fade {
        w = 0.5 * (1.0 - cos(Double.pi * Double(length - 1 - n) / Double(fade)))
      }
      out[n] = Float(0.35 * w * sin(phase))
    }
    return out
  }

  private func analyzeChirpArrival(
    captured: [Float],
    ref: [Float],
    sr: Int,
    startSamplePosition: Int64,
    startNano: Int64
  ) -> [String: Any] {
    var peakAmp: Float = 0.0
    var clippedCount = 0
    for s in captured {
      let a = abs(s)
      if a > peakAmp { peakAmp = a }
      if a >= 0.985 { clippedCount += 1 }
    }
    let clipped = clippedCount >= 8
    let maxLag = max(1, captured.count - ref.count)
    var refEnergy: Double = 0.0
    for r in ref { refEnergy += Double(r) * Double(r) }
    let invRefNorm = refEnergy > 1e-9 ? 1.0 / sqrt(refEnergy) : 0.0

    var bestCoarseLag = 0
    var bestCoarseVal = -1.0
    var sumAbs = 0.0
    var countCoarse = 0
    var lag = 0
    while lag < maxLag {
      var dot = 0.0
      var sigE = 0.0
      var j = 0
      while j < ref.count {
        let c = Double(captured[lag + j])
        dot += c * Double(ref[j])
        sigE += c * c
        j += 2
      }
      let score = sigE > 1e-9 ? abs(dot) / (sqrt(sigE) * sqrt(refEnergy * 0.5)) : 0.0
      sumAbs += score
      countCoarse += 1
      if score > bestCoarseVal {
        bestCoarseVal = score
        bestCoarseLag = lag
      }
      lag += 4
    }

    let directSearchStart = max(0, bestCoarseLag - (sr * 25) / 1000)
    let fineStart = max(0, directSearchStart)
    let fineEnd = min(maxLag - 1, bestCoarseLag + 16)
    var bestLag = bestCoarseLag
    var bestScore = 0.0
    var fineScores = Array(repeating: 0.0, count: max(1, fineEnd - fineStart + 1))

    for l in fineStart...fineEnd {
      var dot = 0.0
      var sigE = 0.0
      for j in 0..<ref.count {
        let c = Double(captured[l + j])
        dot += c * Double(ref[j])
        sigE += c * c
      }
      let score = sigE > 1e-9 ? abs(dot) * invRefNorm / sqrt(sigE) : 0.0
      fineScores[l - fineStart] = score
      if score > bestScore {
        bestScore = score
        bestLag = l
      }
    }

    let directThresh = bestScore * 0.65
    var chosenLag = bestLag
    if fineStart < bestLag {
      for l in fineStart..<bestLag {
        let idx = l - fineStart
        if idx > 0 && idx + 1 < fineScores.count {
          let sc = fineScores[idx]
          if sc >= directThresh && sc >= fineScores[idx - 1] && sc >= fineScores[idx + 1] {
            chosenLag = l
            break
          }
        }
      }
    }

    var refinedLag = Double(chosenLag)
    let cIdx = chosenLag - fineStart
    if cIdx > 0 && cIdx + 1 < fineScores.count {
      let y0 = fineScores[cIdx - 1]
      let y1 = fineScores[cIdx]
      let y2 = fineScores[cIdx + 1]
      let denom = y0 - 2.0 * y1 + y2
      if abs(denom) > 1e-9 {
        let delta = max(-0.5, min(0.5, 0.5 * (y0 - y2) / denom))
        refinedLag += delta
      }
    }

    let noiseFloor = countCoarse > 0 ? max(1e-5, sumAbs / Double(countCoarse)) : 1e-5
    let snrDb = 20.0 * log10(max(1e-5, bestScore / noiseFloor))
    let accepted = !clipped && snrDb >= 10.0 && bestScore >= 0.12
    let rawConf = max(0.0, min(0.95, (snrDb - 6.0) / 24.0))
    lock.lock()
    let controlled = processingControlled
    let hostNs = lastHostTimeNs
    lock.unlock()
    let confidence = controlled ? rawConf : min(rawConf, 0.65)
    let arrivalMs = (refinedLag / Double(sr)) * 1000.0

    var rejectedReason = ""
    if clipped { rejectedReason = "microphone_clipped" }
    else if snrDb < 10.0 || bestScore < 0.12 { rejectedReason = "insufficient_signal_snr" }

    return [
      "accepted": accepted,
      "arrivalOffsetMs": arrivalMs,
      "arrivalSamplePosition": Double(startSamplePosition) + refinedLag,
      "captureStartSamplePosition": startSamplePosition,
      "sampleRate": sr,
      "snrDb": snrDb,
      "peakCorrelation": bestScore,
      "peakAmplitude": Double(peakAmp),
      "clipped": clipped,
      "confidence": confidence,
      "processingControlled": controlled,
      "hostTimestampNs": hostNs,
      "windowStartNano": startNano,
      "rejectedReason": rejectedReason,
    ]
  }

  private func currentMonotonicNs() -> Int64 {
    return Int64(DispatchTime.now().uptimeNanoseconds)
  }

  private func hostTimeToNs(_ hostTime: UInt64) -> Int64 {
    if hostTime == 0 { return 0 }
    var info = mach_timebase_info_data_t(numer: 1, denom: 1)
    mach_timebase_info(&info)
    let numer = UInt64(info.numer)
    let denom = UInt64(max(1, info.denom))
    let q = hostTime / denom
    let r = hostTime % denom
    let ns = q &* numer &+ (r &* numer) / denom
    return Int64(min(ns, UInt64(Int64.max)))
  }
}
