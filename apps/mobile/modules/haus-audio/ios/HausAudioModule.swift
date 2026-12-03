// SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov.
import AVFoundation
import AVKit
import ExpoModulesCore
import ReplayKit

public class HausAudioModule: Module {
  private static let appGroupSuite = "group.app.haus.mobile.audio"
  private static let broadcastExtensionBundleId = "app.haus.mobile.broadcast"
  private let calibrationRecorder = HausAudioCalibrationRecorder()

  public func definition() -> ModuleDefinition {
    Name("HausAudio")

    OnDestroy {
      _ = self.calibrationRecorder.stop()
    }

    AsyncFunction("checkMicrophonePermission") { () -> Bool in
      AVAudioSession.sharedInstance().recordPermission == .granted
    }

    AsyncFunction("requestMicrophonePermission") { (promise: Promise) in
      AVAudioSession.sharedInstance().requestRecordPermission { granted in
        promise.resolve(granted)
      }
    }

    AsyncFunction("presentOutputRoutePicker") { () -> Bool in
      DispatchQueue.main.async {
        let picker = AVRoutePickerView()
        for view in picker.subviews {
          if let button = view as? UIButton {
            button.sendActions(for: .touchUpInside)
            break
          }
        }
      }
      return true
    }

    AsyncFunction("startSystemAudioCapture") { (options: [String: Any]) -> Bool in
      if let defaults = UserDefaults(suiteName: Self.appGroupSuite) {
        if let hubUrl = options["hubUrl"] as? String {
          defaults.set(hubUrl, forKey: "haus_capture_hub_url")
        }
        if let routeId = options["routeId"] as? String {
          defaults.set(routeId, forKey: "haus_capture_route_id")
        }
        if let authToken = options["authToken"] as? String {
          defaults.set(authToken, forKey: "haus_capture_auth_token")
        }
        if let rate = options["sampleRate"] as? Int {
          defaults.set(rate, forKey: "haus_capture_sample_rate")
        }
        if let channels = options["channels"] as? Int {
          defaults.set(channels, forKey: "haus_capture_channels")
        }
        defaults.synchronize()
      }

      DispatchQueue.main.async {
        let picker = RPSystemBroadcastPickerView(frame: .zero)
        picker.preferredExtension = Self.broadcastExtensionBundleId
        picker.showsMicrophoneButton = false
        for view in picker.subviews {
          if let button = view as? UIButton {
            button.sendActions(for: .touchUpInside)
            break
          }
        }
      }
      return true
    }

    AsyncFunction("stopSystemAudioCapture") { () -> Bool in
      if let defaults = UserDefaults(suiteName: Self.appGroupSuite) {
        defaults.removeObject(forKey: "haus_capture_hub_url")
        defaults.removeObject(forKey: "haus_capture_route_id")
        defaults.removeObject(forKey: "haus_capture_auth_token")
        defaults.synchronize()
      }
      return true
    }

    AsyncFunction("getOutputTimingSnapshot") { () -> [String: Any] in
      let session = AVAudioSession.sharedInstance()
      let outputs = session.currentRoute.outputs
      let first = outputs.first
      let portType = first?.portType.rawValue ?? "unknown"
      var btProfile = "none"
      if let pt = first?.portType {
        if pt == .bluetoothA2DP { btProfile = "a2dp" }
        else if pt == .bluetoothHFP { btProfile = "hfp" }
        else if pt == .bluetoothLE { btProfile = "le-audio" }
      }
      return [
        "platform": "ios",
        "sampleRate": Int(session.sampleRate > 0 ? session.sampleRate : 48000),
        "outputLatencyMs": session.outputLatency * 1000.0,
        "inputLatencyMs": session.inputLatency * 1000.0,
        "ioBufferDurationMs": session.ioBufferDuration * 1000.0,
        "routePortType": portType,
        "routeName": first?.portName ?? "Device Output",
        "bluetoothProfile": btProfile,
        "hasHardwareTimestamp": true,
        "includesBluetoothDelay": btProfile != "none" && session.outputLatency >= 0.04,
      ]
    }

    AsyncFunction("startCalibrationCapture") { (sampleRate: Int?) throws -> [String: Any] in
      try self.calibrationRecorder.start(requestedSampleRate: sampleRate ?? 48_000)
    }

    AsyncFunction("measureAmbientNoise") { (durationMs: Int?) throws -> [String: Any] in
      try self.calibrationRecorder.measureAmbientNoise(durationMs: durationMs ?? 800)
    }

    AsyncFunction("measureChirpArrival") { (options: [String: Any]?) throws -> [String: Any] in
      let windowMs = (options?["windowMs"] as? NSNumber)?.intValue ?? 1200
      let chirpDurationMs = (options?["chirpDurationMs"] as? NSNumber)?.intValue ?? 180
      let startHz = (options?["startHz"] as? NSNumber)?.doubleValue ?? 250.0
      let endHz = (options?["endHz"] as? NSNumber)?.doubleValue ?? 4500.0
      return try self.calibrationRecorder.measureChirpArrival(
        windowMs: windowMs,
        chirpDurationMs: chirpDurationMs,
        startHz: startHz,
        endHz: endHz
      )
    }

    AsyncFunction("stopCalibrationCapture") { () -> Bool in
      self.calibrationRecorder.stop()
    }
  }
}
