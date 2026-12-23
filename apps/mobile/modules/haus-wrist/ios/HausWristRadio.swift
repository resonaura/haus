/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import Foundation
import WatchConnectivity

/// A question of the watch that nobody has answered yet.
struct WristQuestion {
  let id: String
  let body: String
  let came: TimeInterval
}

/// The one connection to the watch. It is there before any JavaScript runs, because the system may
/// have started the app only to deliver a message, and it keeps what comes until somebody listens.
final class HausWristRadio: NSObject, WCSessionDelegate {
  static let shared = HausWristRadio()

  var onQuestion: ((WristQuestion) -> Void)?
  var onWatch: (() -> Void)?

  private let lock = NSLock()
  private var replies: [String: ([String: Any]) -> Void] = [:]
  private var waiting: [WristQuestion] = []
  private var listening = false
  private var glance: String?

  func start() {
    guard WCSession.isSupported() else { return }
    let session = WCSession.default
    session.delegate = self
    session.activate()
  }

  /// The watch keeps the last of these, also while its app does not run.
  func push(_ next: String) {
    lock.lock()
    glance = next
    lock.unlock()
    send()
  }

  private func send() {
    lock.lock()
    let next = glance
    lock.unlock()
    let session = WCSession.default
    guard let next, session.activationState == .activated, session.isWatchAppInstalled else { return }
    // `at` makes each context a new one. The system does not deliver one that is like the last.
    try? session.updateApplicationContext(["glance": next, "at": Date().timeIntervalSince1970])
  }

  func listen() {
    lock.lock()
    listening = true
    let missed = waiting
    waiting = []
    lock.unlock()
    missed.forEach { onQuestion?($0) }
  }

  func answer(_ id: String, _ body: String) {
    lock.lock()
    let reply = replies.removeValue(forKey: id)
    lock.unlock()
    reply?(["answer": body])
  }

  func invite(_ invitation: String, done: @escaping (Bool) -> Void) {
    let session = WCSession.default
    guard session.activationState == .activated, session.isReachable else { return done(false) }
    session.sendMessage(
      ["invite": invitation],
      replyHandler: { done($0["joined"] as? Bool ?? false) },
      errorHandler: { _ in done(false) })
  }

  // MARK: WCSessionDelegate

  func session(_ session: WCSession, didReceiveMessage message: [String: Any], replyHandler: @escaping ([String: Any]) -> Void) {
    guard let body = message["ask"] as? String, body.utf8.count <= 4096 else { return replyHandler([:]) }
    let question = WristQuestion(id: UUID().uuidString, body: body, came: ProcessInfo.processInfo.systemUptime)
    lock.lock()
    replies[question.id] = replyHandler
    let now = listening
    if !now { waiting.append(question) }
    lock.unlock()
    if now { onQuestion?(question) }
  }

  func session(_ session: WCSession, activationDidCompleteWith state: WCSessionActivationState, error: Error?) {
    send()
    onWatch?()
  }

  func sessionWatchStateDidChange(_ session: WCSession) {
    send()
    onWatch?()
  }

  /// The watch said who it is.
  func session(_ session: WCSession, didReceiveApplicationContext applicationContext: [String: Any]) {
    onWatch?()
  }

  func sessionDidBecomeInactive(_ session: WCSession) {}

  /// The person switched to another watch.
  func sessionDidDeactivate(_ session: WCSession) {
    session.activate()
  }
}
