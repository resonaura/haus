/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import Foundation
import HausWrist

/// What the watch remembers of the home, and the little of it that a watch face may show.
enum Shelf {
  private struct Kept: Codable {
    let glance: WristGlance
    let at: Double
  }

  private static var file: URL {
    URL.applicationSupportDirectory.appending(path: "glance.json")
  }

  static func glance() -> (glance: WristGlance, at: Double)? {
    guard let data = try? Data(contentsOf: file),
      let kept = try? JSONDecoder().decode(Kept.self, from: data)
    else { return nil }
    return (kept.glance, kept.at)
  }

  /// Keeps the picture, or nothing of it. Says whether a watch face has to be drawn again.
  static func keep(_ glance: WristGlance?, at: Double) -> Bool {
    if let glance, let data = try? JSONEncoder().encode(Kept(glance: glance, at: at)) {
      try? FileManager.default.createDirectory(
        at: .applicationSupportDirectory, withIntermediateDirectories: true)
      try? data.write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    } else {
      try? FileManager.default.removeItem(at: file)
    }
    return FaceShelf.write(
      glance.map { FaceNews(lightsOn: $0.lightsOn, alerts: $0.alerts.count, at: at) })
  }
}
