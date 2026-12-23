/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import Foundation
import HausWrist
import SwiftUI
import WatchKit
import WidgetKit

/// Why a way did not bring an answer.
enum WristTrouble: Error { case unreachable, asleep }

/// A way from the watch to the home.
@MainActor
protocol WristWay {
  func ask(_ request: WristRequest) async throws -> WristAnswer
}

/// What the watch shows, and the only place that sends anything. `HausWrist` decides; this has the
/// clock, the radio and the taps on the wrist.
@MainActor
final class WristModel: ObservableObject {
  @Published private(set) var state = WristState()
  @Published private(set) var now = WristModel.clock()
  @Published var path = NavigationPath()

  let hub = HubLink()
  private let phone = PhoneLink()

  init() {
    if let kept = Shelf.glance() { state.happen(.glance(kept.glance, at: kept.at)) }
    phone.onGlance = { [weak self] glance in self?.receive(glance) }
    phone.onChange = { [weak self] in Task { await self?.wake() } }
    phone.onInvite = { [weak self] invitation in await self?.hub.accept(invitation) ?? false }
    phone.start()
  }

  static func clock() -> Double { Date().timeIntervalSince1970 * 1000 }

  var view: WristView { state.view(at: now) }

  /// The phone when it is near: it has the home open and its radio costs the watch little.
  private var ways: [(WristRoute, any WristWay)] {
    var ways: [(WristRoute, any WristWay)] = []
    if phone.near { ways.append((.phone, phone)) }
    if hub.signedIn { ways.append((.hub, hub)) }
    return ways
  }

  /// Runs while the app is on the screen and ends with it.
  func follow() async {
    await wake()
    var seconds = 0
    while !Task.isCancelled {
      try? await Task.sleep(for: .seconds(1))
      guard !Task.isCancelled else { return }
      now = Self.clock()
      state.happen(.tick(at: now))
      seconds += 1
      // The phone says by itself when something changes. The hub is asked.
      if seconds % (state.route == .phone ? 30 : 5) == 0 { await wake() }
    }
  }

  /// Finds a way, reads the home and asks what became of orders without an answer.
  func wake() async {
    for (route, way) in ways {
      guard let answer = try? await way.ask(.glance), answer.asleep != true else { continue }
      state.happen(.route(route, at: Self.clock()))
      take(answer)
      for id in state.unanswered {
        if let about = try? await way.ask(.about(id)) { take(about) }
      }
      return
    }
    state.happen(.route(.none, at: Self.clock()))
  }

  /// A tap, or a turn of the crown that ended at a value.
  func order(_ tile: WristTile, value: Double? = nil, asked: Bool = false) {
    let id = UUID().uuidString
    state.happen(.order(id: id, tile: tile.id, value: value, asked: asked, at: Self.clock()))
    guard let pending = state.orders.first(where: { $0.order.id == id }) else { return }
    guard pending.phase == .sent else { return WKInterfaceDevice.current().play(.failure) }
    WKInterfaceDevice.current().play(.click)
    // One way, the one that the picture came by. Another could carry the same order out again.
    guard let way = ways.first(where: { $0.0 == state.route })?.1 else { return }
    Task {
      guard let answer = try? await way.ask(.order(pending.order)) else { return }
      take(answer)
      if answer.receipt?.phase == .refused { WKInterfaceDevice.current().play(.failure) }
    }
  }

  private func receive(_ glance: WristGlance?) {
    if let glance { state.happen(.glance(glance, at: Self.clock())) } else { forget() }
    keep()
  }

  private func take(_ answer: WristAnswer) {
    let at = Self.clock()
    if answer.gone == true { forget() }
    if let glance = answer.glance { state.happen(.glance(glance, at: at)) }
    if let receipt = answer.receipt { state.happen(.receipt(receipt, at: at)) }
    now = at
    keep()
  }

  private func forget() {
    state.happen(.gone(at: Self.clock()))
    path = NavigationPath()
  }

  private func keep() {
    if Shelf.keep(state.glance, at: state.heard) { WidgetCenter.shared.reloadAllTimelines() }
  }
}
