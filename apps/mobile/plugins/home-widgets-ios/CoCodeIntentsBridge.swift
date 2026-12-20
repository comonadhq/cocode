import AppIntents
internal import CoCodeHomeWidgets
import CoreSpotlight
import Foundation

/// Connects the shared intents to the JS runtime and keeps Siri and Spotlight in step with the catalog.
enum CoCodeIntentsBridge {
  private static let lock = NSLock()
  nonisolated(unsafe) private static var installed = false
  nonisolated(unsafe) private static var refresh: Task<Void, Never>?

  static func install() {
    let shouldInstall = lock.withLock { () -> Bool in
      if installed { return false }
      installed = true
      return true
    }
    guard shouldInstall else { return }

    CoCodeIntentDispatch.handler = { request in
      do {
        return try await CoCodeHomeWidgetsBridge.shared.dispatchIntent(request)
      } catch is CoCodeHomeWidgetsBridge.IntentTimeout {
        throw CoCodeIntentError.timedOut
      }
    }
    NotificationCenter.default.addObserver(
      forName: CoCodeHomeWidgetsBridge.intentCatalogDidChange,
      object: nil,
      queue: .main
    ) { _ in
      MainActor.assumeIsolated {
        // One refresh at a time, so an older catalog never re-indexes after a newer one.
        refresh = Task { [previous = refresh] in
          await previous?.value
          await catalogDidChange()
        }
      }
    }
  }

  private static func catalogDidChange() async {
    CoCodeAppShortcuts.updateAppShortcutParameters()
    if #available(iOS 18.0, *) {
      let threads = CoCodeIntentCatalog.load().threads.map(ThreadEntity.init)
      try? await CSSearchableIndex.default().deleteAppEntities(ofType: ThreadEntity.self)
      try? await CSSearchableIndex.default().indexAppEntities(threads)
    }
  }
}
