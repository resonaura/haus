/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import ExpoModulesCore
import WidgetKit

/// A shortcut of the icon carries the address of a page, and opens it as a link does.
public class HausSurfaceStart: ExpoAppDelegateSubscriber {
  public func application(
    _ application: UIApplication,
    performActionFor shortcutItem: UIApplicationShortcutItem,
    completionHandler: @escaping (Bool) -> Void
  ) {
    guard let link = shortcutItem.userInfo?["link"] as? String, let url = URL(string: link) else {
      return completionHandler(false)
    }
    application.open(url, options: [:], completionHandler: completionHandler)
  }
}

private struct Shortcut: Decodable {
  let id: String
  let title: String
  let icon: String
  let link: String

  var item: UIApplicationShortcutItem {
    UIApplicationShortcutItem(
      type: id, localizedTitle: title, localizedSubtitle: nil,
      icon: UIApplicationShortcutIcon(systemImageName: icon == "scene" ? "sparkles" : "house"),
      userInfo: ["link": link as NSString])
  }
}

public class HausSurfaceModule: Module {
  /// The widget is another program. It sees this shelf and nothing else of the app.
  private let shelf = UserDefaults(suiteName: "group.app.haus.mobile")

  public func definition() -> ModuleDefinition {
    Name("HausSurface")

    Function("show") { (news: String) in
      if news.isEmpty { shelf?.removeObject(forKey: "news") } else { shelf?.set(news, forKey: "news") }
      WidgetCenter.shared.reloadAllTimelines()
    }

    Function("shortcuts") { (items: String) in
      let shortcuts = (try? JSONDecoder().decode([Shortcut].self, from: Data(items.utf8))) ?? []
      DispatchQueue.main.async { UIApplication.shared.shortcutItems = shortcuts.map(\.item) }
    }
  }
}
