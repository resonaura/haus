/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import ExpoModulesCore
import Foundation
import CryptoKit
import Security

// One isolated ephemeral session per pinned exchange. No cookies, redirects or shared credential storage.
private final class Exchange: NSObject, URLSessionWebSocketDelegate, URLSessionDataDelegate, @unchecked Sendable {
  let pin: String
  var promise: Promise?
  var event: ((String, String) -> Void)?
  private var bytes = Data()
  private var connection: URLSession?
  private var socket: URLSessionWebSocketTask?

  init(_ pin: String) { self.pin = pin }

  func start(_ request: URLRequest, live: Bool) {
    let config = URLSessionConfiguration.ephemeral
    config.httpCookieStorage = nil
    config.urlCredentialStorage = nil
    config.urlCache = nil
    config.timeoutIntervalForRequest = 95
    config.tlsMinimumSupportedProtocolVersion = .TLSv12
    let session = URLSession(configuration: config, delegate: self, delegateQueue: .main)
    connection = session
    if live {
      let ws = session.webSocketTask(with: request)
      socket = ws
      ws.maximumMessageSize = 2048
      ws.resume()
    } else {
      session.dataTask(with: request).resume()
    }
  }

  func close() {
    socket?.cancel(with: .goingAway, reason: nil)
    socket = nil
    connection?.invalidateAndCancel()
    connection = nil
  }

  func urlSession(_ session: URLSession, didReceive challenge: URLAuthenticationChallenge,
                  completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
    guard challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust,
          let trust = challenge.protectionSpace.serverTrust,
          let leaf = (SecTrustCopyCertificateChain(trust) as? [SecCertificate])?.first,
          SHA256.hash(data: SecCertificateCopyData(leaf) as Data).map({ String(format: "%02x", $0) }).joined() == pin,
          SecTrustSetPolicies(trust, SecPolicyCreateBasicX509()) == errSecSuccess,
          SecTrustSetAnchorCertificates(trust, [leaf] as CFArray) == errSecSuccess,
          SecTrustSetAnchorCertificatesOnly(trust, true) == errSecSuccess,
          SecTrustEvaluateWithError(trust, nil) else {
      completionHandler(.cancelAuthenticationChallenge, nil)
      return
    }
    completionHandler(.useCredential, URLCredential(trust: trust))
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                  newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
    completionHandler(nil)
  }

  func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
    if bytes.count + data.count > 16384 { dataTask.cancel(); return }
    bytes.append(data)
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    if error == nil, let response = task.response as? HTTPURLResponse {
      let value: [String: Any] = ["status": response.statusCode, "body": String(decoding: bytes, as: UTF8.self),
                                  "etag": response.value(forHTTPHeaderField: "ETag") ?? ""]
      promise?.resolve(value)
    } else {
      promise?.reject("hub_request_failed", "Secure Hub request failed")
    }
    promise = nil
    event?("close", "")
    event = nil
    close()
  }

  func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask, didOpenWithProtocol protocol: String?) {
    event?("open", "")
    receive()
  }

  func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask, didCloseWith closeCode: URLSessionWebSocketTask.CloseCode, reason: Data?) {
    close()
  }

  private func receive() {
    socket?.receive { [weak self] result in
      DispatchQueue.main.async {
        guard let self else { return }
        if case .success(.string(let message)) = result {
          self.event?("message", message)
          self.receive()
        } else { self.close() }
      }
    }
  }
}

public class HausHubModule: Module {
  private var live: Exchange?
  private var liveId = 0

  public func definition() -> ModuleDefinition {
    Name("HausHub")
    Events("live")
    AsyncFunction("request") { (url: String, pin: String, method: String, headers: [String: String], body: String, promise: Promise) in
      guard let target = URL(string: url), target.scheme == "https" else {
        promise.reject("invalid_hub_url", "HTTPS required")
        return
      }
      var request = URLRequest(url: target)
      request.httpMethod = method
      request.allHTTPHeaderFields = headers
      if !body.isEmpty { request.httpBody = Data(body.utf8) }
      let exchange = Exchange(pin)
      exchange.promise = promise
      exchange.start(request, live: false)
    }
    AsyncFunction("open") { (url: String, pin: String, headers: [String: String], id: Int) in
      guard let target = URL(string: url), target.scheme == "wss" else { throw URLError(.badURL) }
      var request = URLRequest(url: target)
      request.allHTTPHeaderFields = headers
      let exchange = Exchange(pin)
      exchange.event = { [weak self] kind, data in
        self?.sendEvent("live", ["id": id, "kind": kind, "data": data])
      }
      self.live?.close()
      self.liveId = id
      self.live = exchange
      exchange.start(request, live: true)
    }.runOnQueue(.main)
    AsyncFunction("close") { (id: Int) in
      if self.liveId == id { self.live?.close(); self.live = nil }
    }.runOnQueue(.main)
    OnDestroy { self.live?.close() }
  }
}
