/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import Foundation
import Security

/// The session of this watch, in its keychain. It stays on this watch and in no backup, and the
/// complication cannot read it: it is in another group and gets only what `Shelf` keeps for it.
enum Keys {
  private static let item: [CFString: Any] = [
    kSecClass: kSecClassGenericPassword,
    kSecAttrService: "app.haus.watch",
    kSecAttrAccount: "hub",
  ]

  static func read() -> HubSession? {
    var query = item
    query[kSecReturnData] = true
    var found: CFTypeRef?
    guard SecItemCopyMatching(query as CFDictionary, &found) == errSecSuccess, let data = found as? Data
    else { return nil }
    return try? JSONDecoder().decode(HubSession.self, from: data)
  }

  static func write(_ session: HubSession) -> Bool {
    guard let data = try? JSONEncoder().encode(session) else { return false }
    clear()
    var next = item
    next[kSecValueData] = data
    next[kSecAttrAccessible] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
    return SecItemAdd(next as CFDictionary, nil) == errSecSuccess
  }

  static func clear() { SecItemDelete(item as CFDictionary) }
}
