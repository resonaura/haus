/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import Foundation
import HausWrist

/// What the phone hands over so that the watch can go to the hub itself: where it is, and a grant
/// that works once. The session of the phone is not in it.
struct WristInvitation: Decodable, Sendable {
  struct Grant: Codable, Sendable {
    let grantId, hubId, homeId, clientId, clientRole, clientName: String
    let issuedAt: Double
    let revoked: Bool
  }
  let schema: Int
  let hubUrl: String
  let grant: Grant
}

/// The session of this watch. It is a device of the home like any other and can be removed there.
struct HubSession: Codable {
  var hubUrl: String
  var sessionId: String
  var sessionToken: String
  var refreshToken: String?
}

/// The hub, over the network that the watch is on.
@MainActor
final class HubLink: WristWay {
  private var session = Keys.read()
  private lazy var network: URLSession = {
    let config = URLSessionConfiguration.ephemeral
    config.timeoutIntervalForRequest = WristLimits.orderMs / 1000
    config.waitsForConnectivity = false
    return URLSession(configuration: config)
  }()

  var signedIn: Bool { session != nil }

  func accept(_ invitation: WristInvitation) async -> Bool {
    guard invitation.schema == wristSchema else { return false }
    struct Body: Encodable { let grant: WristInvitation.Grant }
    struct Paired: Decodable { let credentials: HubSession }
    guard
      let (status, data) = try? await send(
        "POST", invitation.hubUrl + "/api/auth/pair", Body(grant: invitation.grant)),
      status < 300, let paired = try? JSONDecoder().decode(Paired.self, from: data)
    else { return false }
    var next = paired.credentials
    // The way that worked, and not what the hub believes about its own address.
    next.hubUrl = invitation.hubUrl
    guard Keys.write(next) else { return false }
    session = next
    return true
  }

  func ask(_ request: WristRequest) async throws -> WristAnswer {
    var answer = try await once(request)
    if answer.status == 401 {
      guard await renew() else { return WristAnswer(gone: true) }
      answer = try await once(request)
    }
    guard answer.status < 300 else { throw WristTrouble.unreachable }
    switch request {
    case .glance:
      return WristAnswer(glance: try JSONDecoder().decode(WristGlance.self, from: answer.data))
    case .order, .about:
      return WristAnswer(receipt: try JSONDecoder().decode(WristReceipt.self, from: answer.data))
    }
  }

  private func once(_ request: WristRequest) async throws -> (status: Int, data: Data) {
    guard let session else { throw WristTrouble.unreachable }
    let root = session.hubUrl + "/api/wrist"
    switch request {
    case .glance: return try await send("GET", root, nil as WristOrder?, token: session.sessionToken)
    case .order(let order):
      return try await send("POST", root + "/orders", order, token: session.sessionToken)
    case .about(let id):
      return try await send("GET", root + "/orders/" + id, nil as WristOrder?, token: session.sessionToken)
    }
  }

  /// A session that ended is renewed once. One that was taken away is forgotten, and so is the home.
  private func renew() async -> Bool {
    struct Body: Encodable { let sessionId, refreshToken: String }
    struct Renewed: Decodable { let credentials: HubSession? }
    if let old = session, let token = old.refreshToken,
      let (status, data) = try? await send(
        "POST", old.hubUrl + "/api/auth/refresh", Body(sessionId: old.sessionId, refreshToken: token)),
      status < 300, var next = (try? JSONDecoder().decode(Renewed.self, from: data))?.credentials
    {
      next.hubUrl = old.hubUrl
      if Keys.write(next) {
        session = next
        return true
      }
    }
    Keys.clear()
    session = nil
    return false
  }

  private func send<Body: Encodable>(
    _ method: String, _ address: String, _ body: Body?, token: String? = nil
  ) async throws -> (status: Int, data: Data) {
    guard let url = URL(string: address) else { throw WristTrouble.unreachable }
    var request = URLRequest(url: url)
    request.httpMethod = method
    if let token { request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
    if let body {
      request.setValue("application/json", forHTTPHeaderField: "Content-Type")
      request.httpBody = try JSONEncoder().encode(body)
    }
    let (data, response) = try await network.data(for: request)
    return ((response as? HTTPURLResponse)?.statusCode ?? 0, data)
  }
}
