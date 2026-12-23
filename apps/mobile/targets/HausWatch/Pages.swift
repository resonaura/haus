/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import HausWrist
import KgxWatch
import SwiftUI

/// Tiles of one kind, each with a way to its own page when there is more than a tap to it.
struct Tiles: View {
  @EnvironmentObject private var model: WristModel
  let ids: [String]
  /// A list over several rooms says which one.
  var rooms = false
  @State private var asked: WristTile?

  var body: some View {
    let views = Dictionary(uniqueKeysWithValues: model.view.tiles.map { ($0.id, $0) })
    ForEach(ids.compactMap { model.state.glance?.tile($0) }) { tile in
      let view = views[tile.id]
      WatchTile(
        symbol: tile.symbol,
        title: tile.name,
        detail: [rooms ? tile.room : nil, tile.text].compactMap { $0 }.filter { !$0.isEmpty }
          .joined(separator: " · "),
        on: view?.on ?? tile.on,
        ready: view?.ready ?? false,
        note: view?.words,
        hint: tile.press?.label,
        press: tile.press.map { press in
          { if press.ask == true { asked = tile } else { model.order(tile) } }
        },
        more: tile.dial == nil ? nil : { model.path.append(tile.id) }
      )
    }
    .watchAsk(
      asked.map { "\($0.press?.label ?? "Open") \($0.name)?" } ?? "",
      yes: asked?.press?.label ?? "Yes",
      isPresented: Binding(get: { asked != nil }, set: { if !$0 { asked = nil } })
    ) {
      if let asked { model.order(asked, asked: true) }
    }
  }
}

struct HomePage: View {
  @EnvironmentObject private var model: WristModel

  var body: some View {
    let view = model.view
    WatchPage(title: model.state.glance?.name ?? "Haus", age: view.ageWords) {
      if let glance = model.state.glance {
        ForEach(glance.alerts) { alert in
          VStack(alignment: .leading) {
            Label(alert.title, systemImage: "exclamationmark.triangle.fill").font(.headline)
            Text(alert.text).font(.caption)
          }
          .padding(.vertical, 4)
          .accessibilityElement(children: .combine)
        }
        if !glance.favorites.isEmpty { Tiles(ids: glance.favorites, rooms: true) }
        if !glance.scenes.isEmpty {
          WatchHeading("Scenes")
          Tiles(ids: glance.scenes)
        }
        if !glance.rooms.isEmpty {
          WatchHeading("Rooms")
          ForEach(glance.rooms) { room in
            NavigationLink(room.name, value: room)
          }
        }
        Text(model.state.route.words).font(.caption2).foregroundStyle(.secondary).padding(.top, 8)
      } else {
        Text("Open Haus on your iPhone and sign in to your home.")
          .multilineTextAlignment(.center)
          .padding()
      }
    }
    .navigationDestination(for: WristRoom.self) { RoomPage(id: $0.id) }
    .navigationDestination(for: String.self) { DialPage(id: $0) }
  }
}

/// It looks the room up each time, so a room that goes away leaves an empty page and not an old one.
struct RoomPage: View {
  @EnvironmentObject private var model: WristModel
  let id: String

  var body: some View {
    let room = model.state.glance?.rooms.first { $0.id == id }
    WatchPage(title: room?.name ?? "Room", age: model.view.ageWords) {
      Tiles(ids: room?.tiles ?? [])
    }
  }
}

struct DialPage: View {
  @EnvironmentObject private var model: WristModel
  let id: String

  var body: some View {
    if let tile = model.state.glance?.tile(id), let dial = tile.dial, dial.max > dial.min {
      let view = model.view.tiles.first { $0.id == id }
      WatchDial(
        title: dial.label,
        value: view?.value ?? dial.value,
        in: dial.min...dial.max,
        step: dial.step,
        // While one value is on its way the crown may already go on to the next.
        ready: model.state.glance?.control == true && model.state.route != .none && tile.live,
        note: view?.words,
        format: dial.spoken,
        settled: { model.order(tile, value: $0) }
      )
      .navigationTitle(tile.name)
    } else {
      Text("This device is not here any more.").multilineTextAlignment(.center)
    }
  }
}
