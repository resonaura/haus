/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import Foundation
import HausWrist
import WatchConnectivity
import WatchKit

/// The phone, through `modules/haus-wrist` there.
@MainActor
final class PhoneLink: NSObject, WristWay {
  /// Nothing when the phone has no home any more.
  var onGlance: ((WristGlance?) -> Void)?
  var onChange: (() -> Void)?
  var onInvite: ((WristInvitation) async -> Bool)?

  /// The phone answers now. It may have to start its app first, which the system does.
  var near: Bool {
    WCSession.default.activationState == .activated && WCSession.default.isReachable
  }

  func start() {
    WCSession.default.delegate = self
    WCSession.default.activate()
  }

  func ask(_ request: WristRequest) async throws -> WristAnswer {
    guard near else { throw WristTrouble.unreachable }
    let body = String(decoding: try JSONEncoder().encode(request), as: UTF8.self)
    let said: String = try await withCheckedThrowingContinuation { answer in
      WCSession.default.sendMessage(
        ["ask": body],
        replyHandler: { answer.resume(returning: $0["answer"] as? String ?? "{}") },
        errorHandler: { answer.resume(throwing: $0) })
    }
    return try JSONDecoder().decode(WristAnswer.self, from: Data(said.utf8))
  }

  /// Tells the phone which watch this is. The number is random and lives as long as the app.
  private func introduce() {
    let shelf = UserDefaults.standard
    let id = shelf.string(forKey: "watch") ?? "watch-\(UUID().uuidString)"
    shelf.set(id, forKey: "watch")
    let name = WKInterfaceDevice.current().name
    try? WCSession.default.updateApplicationContext(["id": id, "name": name])
  }

  private func read(_ context: [String: Any]) {
    guard let text = context["glance"] as? String else { return }
    if text.isEmpty {
      onGlance?(nil)
    } else if let glance = try? JSONDecoder().decode(WristGlance.self, from: Data(text.utf8)) {
      onGlance?(glance)
    }
  }
}

extension PhoneLink: WCSessionDelegate {
  nonisolated func session(
    _ session: WCSession, activationDidCompleteWith state: WCSessionActivationState, error: Error?
  ) {
    Task { @MainActor in
      introduce()
      read(session.receivedApplicationContext)
      onChange?()
    }
  }

  nonisolated func sessionReachabilityDidChange(_ session: WCSession) {
    Task { @MainActor in onChange?() }
  }

  nonisolated func session(_ session: WCSession, didReceiveApplicationContext context: [String: Any]) {
    let text = context["glance"] as? String
    Task { @MainActor in if let text { read(["glance": text]) } }
  }

  nonisolated func session(
    _ session: WCSession, didReceiveMessage message: [String: Any],
    replyHandler: @escaping ([String: Any]) -> Void
  ) {
    let invitation = (message["invite"] as? String).flatMap {
      try? JSONDecoder().decode(WristInvitation.self, from: Data($0.utf8))
    }
    Task { @MainActor in
      guard let invitation, let onInvite else { return replyHandler([:]) }
      replyHandler(["joined": await onInvite(invitation)])
    }
  }
}
