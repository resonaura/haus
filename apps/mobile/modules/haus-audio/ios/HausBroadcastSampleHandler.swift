// SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov.
import CoreMedia
import Foundation
import ReplayKit

/// ReplayKit Upload Extension capturing iOS app audio when the user explicitly selects
/// Haus Broadcast in Control Center or the in-app ReplayKit picker, and streaming
/// interleaved Float32 LE PCM chunks to the configured Haus Hub route over authenticated HTTP.
final class HausBroadcastSampleHandler: RPBroadcastSampleHandler {
  private static let appGroupSuite = "group.app.haus.mobile.audio"

  private var endpointUrl: URL?
  private var authToken: String?
  private var expectedChannels: Int = 2
  private var sampleRate: Int = 48_000
  private var ptsUs: Int64 = 0
  private var pendingPcm = Data()
  private var pendingPtsUs: Int64 = 0
  private var pendingRate: Int = 48_000
  private var pendingChannels: Int = 2
  private let uploadQueue = DispatchQueue(label: "app.haus.mobile.broadcast.uplink", qos: .userInteractive)
  private let inFlightSemaphore = DispatchSemaphore(value: 4)
  private var stopped = false
  private lazy var session: URLSession = {
    let cfg = URLSessionConfiguration.ephemeral
    cfg.httpMaximumConnectionsPerHost = 1
    cfg.timeoutIntervalForRequest = 3.0
    cfg.timeoutIntervalForResource = 5.0
    cfg.httpAdditionalHeaders = ["Connection": "keep-alive"]
    return URLSession(configuration: cfg)
  }()

  override func broadcastStarted(withSetupInfo setupInfo: [String: NSObject]?) {
    stopped = false
    ptsUs = 0
    let defaults = UserDefaults(suiteName: Self.appGroupSuite)
    let hubUrl = (setupInfo?["hubUrl"] as? String) ?? defaults?.string(forKey: "haus_capture_hub_url")
    let routeId = (setupInfo?["routeId"] as? String) ?? defaults?.string(forKey: "haus_capture_route_id")
    authToken = (setupInfo?["authToken"] as? String) ?? defaults?.string(forKey: "haus_capture_auth_token")
    sampleRate = defaults?.integer(forKey: "haus_capture_sample_rate") ?? 48_000
    if sampleRate <= 0 { sampleRate = 48_000 }
    expectedChannels = defaults?.integer(forKey: "haus_capture_channels") ?? 2
    if expectedChannels <= 0 { expectedChannels = 2 }

    if let hub = hubUrl?.trimmingCharacters(in: CharacterSet(charactersIn: "/")),
       let rid = routeId, !hub.isEmpty, !rid.isEmpty {
      endpointUrl = URL(string: "\(hub)/api/media/routes/\(rid)/pcm")
    }
  }

  override func broadcastPaused() {}
  override func broadcastResumed() {}

  override func broadcastFinished() {
    if let url = endpointUrl {
      uploadQueue.sync {
        if !self.pendingPcm.isEmpty {
          let flush = self.pendingPcm
          let flushPts = self.pendingPtsUs
          let flushRate = self.pendingRate
          let flushCh = self.pendingChannels
          self.pendingPcm.removeAll(keepingCapacity: false)
          self.dispatchBatch(data: flush, url: url, rate: flushRate, channels: flushCh, ptsUs: flushPts)
        }
      }
    }
    stopped = true
    session.finishTasksAndInvalidate()
    endpointUrl = nil
    authToken = nil
  }

  override func processSampleBuffer(_ sampleBuffer: CMSampleBuffer, with sampleBufferType: RPSampleBufferType) {
    guard !stopped, sampleBufferType == .audioApp, let targetUrl = endpointUrl else { return }
    guard let formatDesc = CMSampleBufferGetFormatDescription(sampleBuffer),
          let asbdPtr = CMAudioFormatDescriptionGetStreamBasicDescription(formatDesc) else {
      return
    }
    let asbd = asbdPtr.pointee
    let channels = max(1, Int(asbd.mChannelsPerFrame))
    let rate = max(8_000, Int(asbd.mSampleRate))
    let numSamples = CMSampleBufferGetNumSamples(sampleBuffer)
    guard numSamples > 0 else { return }

    var blockBuffer: CMBlockBuffer?
    var audioBufferList = AudioBufferList(
      mNumberBuffers: 1,
      mBuffers: AudioBuffer(mNumberChannels: 0, mDataByteSize: 0, mData: nil)
    )
    let status = CMSampleBufferGetAudioBufferListWithRetainedBlockBuffer(
      sampleBuffer,
      bufferListSizeNeededOut: nil,
      bufferListOut: &audioBufferList,
      bufferListSize: MemoryLayout<AudioBufferList>.size,
      blockBufferAllocator: nil,
      blockBufferMemoryAllocator: nil,
      flags: UInt32(kCMSampleBufferFlag_AudioBufferList_Assure16ByteAlignment),
      blockBufferOut: &blockBuffer
    )
    guard status == noErr, let rawPtr = audioBufferList.mBuffers.mData else { return }
    let byteCount = Int(audioBufferList.mBuffers.mDataByteSize)
    guard byteCount > 0 else { return }

    let isFloat = (asbd.mFormatFlags & kAudioFormatFlagIsFloat) != 0
    let isBigEndian = (asbd.mFormatFlags & kAudioFormatFlagIsBigEndian) != 0
    let floatData = normalizeToFloat32LE(
      rawPtr: rawPtr,
      byteCount: byteCount,
      bitsPerChannel: Int(asbd.mBitsPerChannel),
      isFloat: isFloat,
      isBigEndian: isBigEndian
    )
    guard !floatData.isEmpty else { return }

    let currentPts = ptsUs
    ptsUs += (Int64(numSamples) * 1_000_000) / Int64(rate)
    enqueueUpload(data: floatData, url: targetUrl, rate: rate, channels: channels, ptsUs: currentPts)
  }

  private func normalizeToFloat32LE(
    rawPtr: UnsafeMutableRawPointer,
    byteCount: Int,
    bitsPerChannel: Int,
    isFloat: Bool,
    isBigEndian: Bool
  ) -> Data {
    if isFloat && bitsPerChannel == 32 && !isBigEndian {
      return Data(bytes: rawPtr, count: byteCount)
    }
    if !isFloat && bitsPerChannel == 16 {
      let count = byteCount / 2
      let src = rawPtr.bindMemory(to: Int16.self, capacity: count)
      var out = [Float32](repeating: 0, count: count)
      for i in 0..<count {
        let sample = isBigEndian ? Int16(bigEndian: src[i]) : Int16(littleEndian: src[i])
        out[i] = Float32(sample) / 32768.0
      }
      return out.withUnsafeBufferPointer { Data(buffer: $0) }
    }
    return Data()
  }

  private func enqueueUpload(data: Data, url: URL, rate: Int, channels: Int, ptsUs: Int64) {
    // Accumulate ~100ms PCM batches on a single keep-alive HTTP connection so ReplayKit stays
    // far below its 50 MB memory cap and avoids 50 req/s HTTP framing overhead.
    uploadQueue.async { [weak self] in
      guard let self = self, !self.stopped else { return }
      let targetBytes = max(1024, (rate / 10) * channels * MemoryLayout<Float32>.size)
      if self.pendingPcm.isEmpty {
        self.pendingPtsUs = ptsUs
        self.pendingRate = rate
        self.pendingChannels = channels
      } else if self.pendingRate != rate || self.pendingChannels != channels {
        let flush = self.pendingPcm
        self.pendingPcm.removeAll(keepingCapacity: true)
        self.dispatchBatch(data: flush, url: url, rate: self.pendingRate, channels: self.pendingChannels, ptsUs: self.pendingPtsUs)
        self.pendingPtsUs = ptsUs
        self.pendingRate = rate
        self.pendingChannels = channels
      }
      self.pendingPcm.append(data)
      if self.pendingPcm.count >= targetBytes {
        let batch = self.pendingPcm
        let batchPts = self.pendingPtsUs
        self.pendingPcm.removeAll(keepingCapacity: true)
        self.dispatchBatch(data: batch, url: url, rate: rate, channels: channels, ptsUs: batchPts)
      }
    }
  }

  private func dispatchBatch(data: Data, url: URL, rate: Int, channels: Int, ptsUs: Int64) {
    guard inFlightSemaphore.wait(timeout: .now()) == .success else { return }
    var req = URLRequest(url: url)
    req.httpMethod = "POST"
    req.httpBody = data
    req.setValue("keep-alive", forHTTPHeaderField: "Connection")
    req.setValue("application/octet-stream", forHTTPHeaderField: "Content-Type")
    req.setValue(String(rate), forHTTPHeaderField: "X-Haus-Sample-Rate")
    req.setValue(String(channels), forHTTPHeaderField: "X-Haus-Channels")
    req.setValue(String(ptsUs), forHTTPHeaderField: "X-Haus-Pts-Us")
    if let token = self.authToken, !token.isEmpty {
      req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
    }
    let task = self.session.dataTask(with: req) { [weak self] _, resp, _ in
      guard let self = self else { return }
      defer { self.inFlightSemaphore.signal() }
      if let http = resp as? HTTPURLResponse,
         http.statusCode == 401 || http.statusCode == 403 || http.statusCode == 404 {
        self.stopped = true
        self.finishBroadcastWithError(
          NSError(
            domain: "app.haus.mobile.broadcast",
            code: http.statusCode,
            userInfo: [NSLocalizedDescriptionKey: "Haus route authorization ended."]
          )
        )
      }
    }
    task.resume()
  }
}
