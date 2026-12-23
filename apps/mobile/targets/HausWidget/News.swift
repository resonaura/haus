/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import Foundation

/// `packages/client/src/surface/contract.ts` in Swift.
struct SurfaceTile: Decodable, Identifiable {
  let id: String
  let name: String
  let text: String
  let icon: String
  let on: Bool
  let live: Bool
  let link: String

  var symbol: String {
    switch icon {
    case "light": return on ? "lightbulb.fill" : "lightbulb"
    case "plug": return "powerplug"
    case "climate": return "thermometer.medium"
    case "cover": return "blinds.vertical.closed"
    case "lock": return on ? "lock.open" : "lock"
    case "fan": return "fan"
    case "media": return "hifispeaker"
    case "sensor": return "sensor"
    case "scene": return "sparkles"
    default: return "house"
    }
  }
}

struct SurfaceNews: Decodable {
  let schema: Int
  let name: String
  /// When the phone heard it, in milliseconds.
  let at: Double
  let lightsOn: Int
  let alerts: Int
  let tiles: [SurfaceTile]

  var heard: Date { Date(timeIntervalSince1970: at / 1000) }
  /// A number from longer ago is shown as one that is not known.
  var end: Date { heard.addingTimeInterval(60 * 60) }

  static func read() -> SurfaceNews? {
    guard let kept = UserDefaults(suiteName: "group.app.haus.mobile")?.string(forKey: "news"),
      let news = try? JSONDecoder().decode(SurfaceNews.self, from: Data(kept.utf8)), news.schema == 1
    else { return nil }
    return news
  }
}
