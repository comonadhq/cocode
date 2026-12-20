import ExpoModulesCore
import Foundation
#if canImport(WidgetKit)
import WidgetKit
#endif

public final class CoCodeHomeWidgetsBridge: @unchecked Sendable {
  public static let shared = CoCodeHomeWidgetsBridge()
  public static let intentCatalogDidChange = Notification.Name("CoCodeIntentCatalogDidChange")

  public struct IntentTimeout: Error {}

  private let lock = NSLock()
  private var emitterToken: UUID?
  private var intentEmitter: ((String) -> Void)?
  private var pendingIntents: [(id: String, envelope: String)] = []
  private var intentReplies: [String: CheckedContinuation<String, Error>] = [:]

  public static func resolveAppGroup() -> String? {
    for key in ["COCODE_APP_GROUP", "ExpoWidgetsAppGroupIdentifier"] {
      if let value = (Bundle.main.object(forInfoDictionaryKey: key) as? String)?
        .trimmingCharacters(in: .whitespacesAndNewlines),
        !value.isEmpty
      {
        return value
      }
    }
    return nil
  }

  public func dispatchIntent(_ requestJSON: String) async throws -> String {
    let id = UUID().uuidString
    // JS skips mutations past this so late work never runs after Siri or Shortcuts times out.
    let expiresAt = Int((Date().timeIntervalSince1970 + 15) * 1000)
    let envelope = "{\"id\":\"\(id)\",\"expiresAt\":\(expiresAt),\"request\":\(requestJSON)}"
    let timeout = Task {
      try await Task.sleep(for: .seconds(25))
      self.finishIntent(id, .failure(IntentTimeout()))
    }
    defer { timeout.cancel() }
    return try await withCheckedThrowingContinuation { continuation in
      let emitter: ((String) -> Void)? = lock.withLock {
        intentReplies[id] = continuation
        if intentEmitter == nil {
          pendingIntents.append((id, envelope))
        }
        return intentEmitter
      }
      emitter?(envelope)
    }
  }

  public func respondToIntent(requestId: String, responseJson: String) {
    finishIntent(requestId, .success(responseJson))
  }

  func setIntentEmitter(token: UUID, emit: ((String) -> Void)?) {
    let pending: [String] = lock.withLock {
      if let emit {
        emitterToken = token
        intentEmitter = emit
        defer { pendingIntents = [] }
        return pendingIntents.map(\.envelope)
      }
      if emitterToken == token {
        emitterToken = nil
        intentEmitter = nil
      }
      return []
    }
    guard let emit else { return }
    for envelope in pending {
      emit(envelope)
    }
  }

  private func finishIntent(_ id: String, _ result: Result<String, Error>) {
    let continuation = lock.withLock {
      pendingIntents.removeAll { $0.id == id }
      return intentReplies.removeValue(forKey: id)
    }
    continuation?.resume(with: result)
  }
}

public final class CoCodeHomeWidgetsModule: Module {
  private static let homeWidgetKind = "HomeWidget"
  private static let homeWidgetStorageKey = "cocode.widget.HomeWidget"
  private static let homeWidgetEditsPrefix = "cocode.widget.HomeWidget.edits."
  private static let intentCatalogStorageKey = "cocode.intents.catalog"

  private static let snapshotQueue = DispatchQueue(
    label: "cocode.home-widgets.snapshots",
    qos: .utility
  )
  private static let snapshotLock = NSLock()
  private static var lastPublishedSnapshotJson: String?

  private let emitterToken = UUID()

  private static func defaults() -> UserDefaults? {
    guard let suiteName = CoCodeHomeWidgetsBridge.resolveAppGroup() else { return nil }
    return UserDefaults(suiteName: suiteName)
  }

  public func definition() -> ModuleDefinition {
    Name("CoCodeHomeWidgets")
    Events("onIntentRequest")

    Function("setHomeWidgetSnapshot") { (snapshotJson: String) in
      let shouldPublish: Bool = Self.snapshotLock.withLock {
        if Self.lastPublishedSnapshotJson == snapshotJson { return false }
        Self.lastPublishedSnapshotJson = snapshotJson
        return true
      }
      guard shouldPublish else { return }
      Self.snapshotQueue.async {
        guard let defaults = Self.defaults() else { return }
        defaults.set(snapshotJson, forKey: Self.homeWidgetStorageKey)
        #if canImport(WidgetKit)
        WidgetCenter.shared.reloadTimelines(ofKind: Self.homeWidgetKind)
        #endif
      }
    }

    Function("readHomeWidgetEdits") { () -> String in
      guard let defaults = Self.defaults() else { return "{}" }
      var edits: [String: Any] = [:]
      for (name, value) in defaults.dictionaryRepresentation()
      where name.hasPrefix(Self.homeWidgetEditsPrefix) {
        guard let raw = value as? String,
          let edit = try? JSONSerialization.jsonObject(with: Data(raw.utf8))
        else { continue }
        edits[String(name.dropFirst(Self.homeWidgetEditsPrefix.count))] = edit
      }
      guard let data = try? JSONSerialization.data(withJSONObject: edits) else { return "{}" }
      return String(decoding: data, as: UTF8.self)
    }

    Function("removeHomeWidgetEdits") { (keys: [String], revs: [Double]) in
      guard let defaults = Self.defaults() else { return }
      for (key, rev) in zip(keys, revs) {
        let name = Self.homeWidgetEditsPrefix + key
        guard let raw = defaults.string(forKey: name),
          let edit = (try? JSONSerialization.jsonObject(with: Data(raw.utf8))) as? [String: Any],
          (edit["rev"] as? NSNumber)?.doubleValue == rev
        else { continue }
        defaults.removeObject(forKey: name)
      }
    }

    Function("clearHomeWidgetEdits") { (throughRevision: Double?) in
      guard let defaults = Self.defaults() else { return }
      for (name, value) in defaults.dictionaryRepresentation()
      where name.hasPrefix(Self.homeWidgetEditsPrefix) {
        guard let throughRevision else {
          defaults.removeObject(forKey: name)
          continue
        }
        guard let raw = value as? String,
          let edit = (try? JSONSerialization.jsonObject(with: Data(raw.utf8))) as? [String: Any],
          let rev = (edit["rev"] as? NSNumber)?.doubleValue,
          rev <= throughRevision
        else { continue }
        defaults.removeObject(forKey: name)
      }
    }

    Function("setIntentCatalog") { (catalogJson: String) in
      Self.defaults()?.set(catalogJson, forKey: Self.intentCatalogStorageKey)
      NotificationCenter.default.post(
        name: CoCodeHomeWidgetsBridge.intentCatalogDidChange,
        object: nil
      )
    }

    Function("respondToIntent") { (requestId: String, responseJson: String) in
      CoCodeHomeWidgetsBridge.shared.respondToIntent(
        requestId: requestId,
        responseJson: responseJson
      )
    }

    Function("setIntentListenerReady") { (ready: Bool) in
      if ready {
        CoCodeHomeWidgetsBridge.shared.setIntentEmitter(token: self.emitterToken) { [weak self] envelope in
          self?.sendEvent("onIntentRequest", ["envelope": envelope])
        }
      } else {
        CoCodeHomeWidgetsBridge.shared.setIntentEmitter(token: self.emitterToken, emit: nil)
      }
    }

    OnDestroy {
      CoCodeHomeWidgetsBridge.shared.setIntentEmitter(token: self.emitterToken, emit: nil)
    }
  }
}
