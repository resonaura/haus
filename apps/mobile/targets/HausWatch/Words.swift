/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import HausWrist
import KgxWatch

/// What the model says in short names, for a person.
extension WristTileView {
  var words: WatchNote? {
    switch note {
    case nil: return nil
    case "sending": return .working("Sending")
    case "sent": return .working("Sent")
    case "done": return .done("Done")
    case "uncertain", "unknown": return .trouble("No answer. Look at it before you try again.")
    case "offline": return .trouble("Not reachable now")
    case "look_only": return .trouble("You can only look")
    case "changed", "other_home": return .trouble("Changed. Try again.")
    case "late": return .trouble("Too late. Try again.")
    default: return .trouble("Did not work")
    }
  }
}

extension WristTile {
  var symbol: String {
    switch icon {
    case "light": return "lightbulb"
    case "plug": return "powerplug"
    case "climate": return "thermometer.medium"
    case "cover": return "blinds.horizontal.closed"
    case "lock": return on ? "lock.open" : "lock"
    case "fan": return "fan"
    case "media": return "hifispeaker"
    case "sensor": return "sensor"
    case "scene": return "sparkles"
    default: return "circle.grid.2x2"
    }
  }
}

extension WristView {
  /// How old the picture is, or nothing while it is fresh.
  var ageWords: String? {
    guard age == .old else { return nil }
    if minutes == 0 { return "Not live" }
    if minutes < 60 { return "\(minutes) min ago" }
    return minutes < 48 * 60 ? "\(minutes / 60) h ago" : "\(minutes / 1440) days ago"
  }
}

extension WristRoute {
  /// Which way the watch takes, so that a person knows what has to be near.
  var words: String {
    switch self {
    case .phone: return "Through your iPhone"
    case .hub: return "Directly to the hub"
    case .none: return "Your iPhone and the hub cannot be reached"
    }
  }
}
