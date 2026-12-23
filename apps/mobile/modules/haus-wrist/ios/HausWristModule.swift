/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import ExpoModulesCore
import WatchConnectivity

/// Connects to the watch when the app starts, whatever started it.
public class HausWristStart: ExpoAppDelegateSubscriber {
  public func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    HausWristRadio.shared.start()
    return true
  }
}

public class HausWristModule: Module {
  public func definition() -> ModuleDefinition {
    Name("HausWrist")
    Events("request", "watch")

    Constant("supported") { WCSession.isSupported() }

    OnCreate {
      HausWristRadio.shared.onQuestion = { [weak self] question in
        let waited = (ProcessInfo.processInfo.systemUptime - question.came) * 1000
        self?.sendEvent("request", ["id": question.id, "body": question.body, "waited": waited])
      }
      HausWristRadio.shared.onWatch = { [weak self] in self?.sendEvent("watch", [:]) }
    }

    OnDestroy {
      HausWristRadio.shared.onQuestion = nil
      HausWristRadio.shared.onWatch = nil
    }

    Function("watch") { () -> [String: Any]? in
      let session = WCSession.default
      guard session.activationState == .activated, session.isPaired else { return nil }
      // The watch says who it is when its app opens for the first time. The system keeps that.
      let said = session.receivedApplicationContext
      let id = said["id"] as? String ?? ""
      return [
        "id": id,
        "name": said["name"] as? String ?? "Apple Watch",
        "app": session.isWatchAppInstalled && !id.isEmpty,
      ]
    }

    Function("push") { (glance: String) in HausWristRadio.shared.push(glance) }
    Function("answer") { (id: String, body: String) in HausWristRadio.shared.answer(id, body) }
    Function("listen") { HausWristRadio.shared.listen() }

    AsyncFunction("invite") { (invitation: String, promise: Promise) in
      HausWristRadio.shared.invite(invitation) { promise.resolve($0) }
    }
  }
}
