/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import Foundation

// The messages of `packages/core/src/wrist/contract.ts`. A field that this app does not know is
// skipped, and an icon or a unit from a newer phone becomes an ordinary one.

public let wristSchema = 1

public enum WristLimits {
  public static let orderMs: Double = 10_000
  public static let freshMs: Double = 90_000
}

public enum WristWant: String, Codable, Sendable { case on, off }

public struct WristPress: Codable, Equatable, Sendable {
  public var act: String
  public var label: String
  public var want: WristWant?
  public var ask: Bool?
}

public struct WristDial: Codable, Equatable, Sendable {
  public var act: String
  public var label: String
  public var value: Double
  public var min: Double
  public var max: Double
  public var step: Double
  public var unit: String
}

public struct WristTile: Codable, Equatable, Identifiable, Sendable {
  public var id: String
  public var name: String
  public var room: String?
  public var icon: String
  public var text: String
  public var on: Bool
  public var live: Bool
  public var press: WristPress?
  public var dial: WristDial?
}

public struct WristRoom: Codable, Hashable, Identifiable, Sendable {
  public var id: String
  public var name: String
  public var tiles: [String]
}

public struct WristAlert: Codable, Equatable, Identifiable, Sendable {
  public var id: String
  public var title: String
  public var text: String
}

public struct WristGlance: Codable, Equatable, Sendable {
  public var schema: Int
  public var source: String
  public var number: Int
  public var home: String
  public var name: String
  public var control: Bool
  public var live: Bool
  public var tiles: [WristTile]
  public var favorites: [String]
  public var scenes: [String]
  public var rooms: [WristRoom]
  public var alerts: [WristAlert]
  public var lightsOn: Int

  public func tile(_ id: String) -> WristTile? { tiles.first { $0.id == id } }
}

public struct WristOrder: Codable, Equatable, Sendable {
  public var schema: Int
  public var id: String
  public var home: String
  public var tile: String
  public var act: String
  public var want: WristWant?
  public var value: Double?
  public var asked: Bool?
  public var waits: Double
}

public enum WristPhase: String, Codable, Sendable {
  /// It has left the watch and nobody has answered. Only the watch itself says this.
  case sent
  case accepted, confirmed, refused, uncertain
}

public enum WristReason: String, Codable, Sendable {
  case lookOnly = "look_only"
  case otherHome = "other_home"
  case askFirst = "ask_first"
  case changed, offline, late, unknown, failed

  /// A reason from a newer phone is still a refusal.
  public init(from decoder: Decoder) throws {
    self = Self(rawValue: try decoder.singleValueContainer().decode(String.self)) ?? .failed
  }
}

public struct WristReceipt: Codable, Equatable, Sendable {
  public var id: String
  public var phase: WristPhase
  public var reason: WristReason?
}

public struct WristAnswer: Codable, Sendable {
  public var asleep: Bool?
  public var gone: Bool?
  public var glance: WristGlance?
  public var receipt: WristReceipt?

  public init(gone: Bool? = nil, glance: WristGlance? = nil, receipt: WristReceipt? = nil) {
    self.gone = gone
    self.glance = glance
    self.receipt = receipt
  }
}

/// A question to the phone. To a hub the same goes with paths.
public enum WristRequest: Encodable, Sendable {
  case glance
  case order(WristOrder)
  case about(String)

  private enum Key: String, CodingKey { case ask, order, id }

  public func encode(to encoder: Encoder) throws {
    var box = encoder.container(keyedBy: Key.self)
    switch self {
    case .glance:
      try box.encode("glance", forKey: .ask)
    case .order(let order):
      try box.encode("order", forKey: .ask)
      try box.encode(order, forKey: .order)
    case .about(let id):
      try box.encode("about", forKey: .ask)
      try box.encode(id, forKey: .id)
    }
  }
}
