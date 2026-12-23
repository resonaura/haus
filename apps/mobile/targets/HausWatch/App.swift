/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import SwiftUI

@main
struct HausWatchApp: App {
  @Environment(\.scenePhase) private var phase
  @StateObject private var model = WristModel()

  var body: some Scene {
    WindowGroup {
      NavigationStack(path: $model.path) { HomePage() }
        .environmentObject(model)
        .task(id: phase) { if phase == .active { await model.follow() } }
    }
  }
}
