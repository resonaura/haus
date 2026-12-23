/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import Foundation

// `packages/core/src/wrist/face.ts` in Swift. `VectorTests` holds the two together: a change goes
// there first, and then here until the vectors pass.

public enum WristRoute: String, Codable, Sendable { case phone, hub, none }

public struct WristPending: Codable, Equatable, Sendable {
  public var order: WristOrder
  public var phase: WristPhase
  public var reason: WristReason?
  public var at: Double

  var waiting: Bool { phase == .sent || phase == .accepted }
}

public struct WristState: Codable, Equatable, Sendable {
  public var route: WristRoute = .none
  public var glance: WristGlance?
  public var heard: Double = 0
  public var orders: [WristPending] = []

  public init() {}
}

public enum WristEvent: Sendable {
  case route(WristRoute, at: Double)
  case glance(WristGlance, at: Double)
  case gone(at: Double)
  case order(id: String, tile: String, value: Double?, asked: Bool, at: Double)
  case receipt(WristReceipt, at: Double)
  case tick(at: Double)
}

/// How long the end of an order is shown.
private let shownMs: Double = 4_000

/// Whether the picture of the home already shows what the order was for.
private func shows(_ tile: WristTile?, _ order: WristOrder) -> Bool {
  guard let tile, tile.live else { return false }
  if let want = order.want { return tile.on == (want == .on) }
  // Devices round: 60 % comes back as 59.
  guard let value = order.value, let dial = tile.dial else { return false }
  return abs(dial.value - value) <= dial.step / 2
}

extension WristState {
  /// The order for a tap or a turn, or nothing where the tile offers none.
  private func newOrder(id: String, tile name: String, value: Double?, asked: Bool, at: Double) -> WristPending? {
    guard let glance, let tile = glance.tile(name) else { return nil }
    guard let act = value == nil ? tile.press?.act : tile.dial?.act else { return nil }
    // A second tap before the first has an answer is the same tap, by a person who saw nothing
    // move. A turn that goes on is not: where the crown stops is what the person wants.
    if value == nil, orders.contains(where: { $0.waiting && $0.order.tile == name }) { return nil }
    var order = WristOrder(
      schema: wristSchema, id: id, home: glance.home, tile: tile.id, act: act,
      want: nil, value: nil, asked: asked ? true : nil, waits: WristLimits.orderMs)
    if let value, var dial = tile.dial {
      dial.value = value
      order.value = dial.turned(0)
    } else {
      order.want = tile.press?.want
    }
    func refused(_ reason: WristReason) -> WristPending {
      WristPending(order: order, phase: .refused, reason: reason, at: at)
    }
    if !glance.control { return refused(.lookOnly) }
    // Nothing waits on a watch for a better moment. A door must not open an hour later.
    if route == .none || !tile.live { return refused(.offline) }
    if value == nil, tile.press?.ask == true, !asked { return refused(.askFirst) }
    return WristPending(order: order, phase: .sent, reason: nil, at: at)
  }

  public mutating func happen(_ event: WristEvent) {
    switch event {
    case .route(let next, _):
      route = next
    case .glance(let next, let at):
      guard next.schema == wristSchema else { return }
      if let before = glance, before.source == next.source, next.number < before.number { return }
      // Another home knows nothing about what was asked of the last one.
      if let before = glance, before.home != next.home { orders = [] }
      glance = next
      heard = at
      for index in orders.indices where orders[index].waiting {
        guard shows(next.tile(orders[index].order.tile), orders[index].order) else { continue }
        orders[index].phase = .confirmed
        orders[index].at = at
      }
    case .gone:
      let kept = route
      self = WristState()
      route = kept
    case .order(let id, let tile, let value, let asked, let at):
      guard let pending = newOrder(id: id, tile: tile, value: value, asked: asked, at: at) else { return }
      orders.removeAll { $0.order.tile == pending.order.tile }
      orders.append(pending)
    case .receipt(let receipt, let at):
      guard let index = orders.firstIndex(where: { $0.order.id == receipt.id }),
        orders[index].waiting, orders[index].phase != receipt.phase
      else { return }
      orders[index].phase = receipt.phase
      orders[index].reason = receipt.reason
      orders[index].at = at
    case .tick(let at):
      orders.removeAll { $0.phase != .sent && at - $0.at >= shownMs }
      for index in orders.indices
      where orders[index].phase == .sent && at - orders[index].at >= WristLimits.orderMs {
        orders[index].phase = .uncertain
        orders[index].at = at
      }
    }
  }

  /// Orders that left and have no answer. After a break the watch asks about these, and only asks.
  public var unanswered: [String] { orders.filter { $0.phase == .sent }.map(\.order.id) }
}

/// Halves go up, also below zero. `rounded()` takes them away from zero.
private func nearest(_ value: Double) -> Double { (value + 0.5).rounded(.down) }

extension WristDial {
  /// The value after some clicks of the crown, on a step of the dial and within its ends.
  public func turned(_ clicks: Int) -> Double {
    let steps = nearest((value - min) / step) + Double(clicks)
    let next = Swift.min(max, Swift.max(min, min + steps * step))
    return nearest(next * 100) / 100
  }

  public func spoken(_ value: Double) -> String {
    let number = value == value.rounded() ? String(Int(value)) : String(format: "%.1f", value)
    return unit == "K" ? "\(number) K" : "\(number)\(unit)"
  }
}

public struct WristTileView: Codable, Equatable, Sendable {
  public var id: String
  /// As it will be when the order that is on its way is carried out.
  public var on: Bool
  public var value: Double?
  /// `sending`, `sent`, `done`, `uncertain` or the reason of a refusal.
  public var note: String?
  /// A tap or a turn does something now.
  public var ready: Bool
}

public struct WristView: Codable, Equatable, Sendable {
  public enum Age: String, Codable, Sendable { case now, old, none }
  public var age: Age
  public var minutes: Int
  public var tiles: [WristTileView]
}

extension WristPending {
  var note: String {
    switch phase {
    case .sent: return "sending"
    case .accepted: return "sent"
    case .confirmed: return "done"
    case .uncertain: return "uncertain"
    case .refused: return (reason ?? .failed).rawValue
    }
  }
}

extension WristState {
  public func view(at now: Double) -> WristView {
    guard let glance else { return WristView(age: .none, minutes: 0, tiles: []) }
    let passed = Swift.max(0, now - heard)
    let fresh = route != .none && glance.live && passed <= WristLimits.freshMs
    return WristView(
      age: fresh ? .now : .old,
      minutes: Int(passed / 60_000),
      tiles: glance.tiles.map { tile in
        let pending = orders.first { $0.order.tile == tile.id }
        let expected = pending.flatMap { $0.waiting ? $0.order : nil }
        return WristTileView(
          id: tile.id,
          on: expected?.want.map { $0 == .on } ?? tile.on,
          value: expected?.value ?? tile.dial?.value,
          note: pending?.note,
          ready: glance.control && route != .none && tile.live
            && (tile.press != nil || tile.dial != nil) && expected == nil)
      })
  }
}
